/** Wires the pure `AttentionEngine` to real filesystem readers + the SSE push.
 *
 *  Keeps the engine class free of fs/CLI concerns (so its unit tests inject
 *  fakes) while this module owns the concrete readers:
 *   - sessions: `readAllSessionsFromStateFiles` — direct state-file HOT read
 *     (carries crashed/statusEnteredAt/exitCode/spawnedBy), NOT the CLI-spawning
 *     reconcile path.
 *   - tasks: per loaded project, `loadTaskStore(join(path, TASKS_DIR))`, reused for a
 *     few seconds.
 *   - pins: `getPinnedSessions(project)`.
 *   - watermarks: `getUnreadWatermarks()`.
 */

import { join } from 'path'
import { TASKS_DIR } from 'yaco-cli/core/paths'
import { loadTaskStore } from 'yaco-cli/core/task'
import { clampNotice } from 'yaco-cli/core/agent'
import { loadProjects } from './projects'
import { readAllSessionsFromStateFiles } from './agent'
import { getPinnedSessions, renamePinnedSessions, getUnreadWatermarks, mergeUnreadWatermarks, addDismissedActGeneration, getDismissedActGenerations, removeDismissedActGenerations } from './ui-state'
import { broadcastAttention, broadcastChange } from './notify'
import { deliverPush } from './web-push'
import { PushQueue } from './web-push/queue'
import { appendEvent, readEvents } from './eventsLog'
import { AttentionEngine, collectEvents } from './attention-engine'
import { projectAttention, type AttentionSnapshot, type LiveSession, type LiveTask } from './attention-projection'

/** Normalize a task's bound agents to the canonical `string[]` (spec §8). */
function normalizeAgents(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((a): a is string => typeof a === 'string')
  if (typeof raw === 'string' && raw) return [raw]
  return []
}

const listProjects = async (): Promise<string[]> => (await loadProjects()).map((p) => p.name)

async function loadLiveTasks(): Promise<LiveTask[]> {
  const projects = await loadProjects()
  const out: LiveTask[] = []
  for (const project of projects) {
    const tasksPath = join(project.path, TASKS_DIR)
    let store: Awaited<ReturnType<typeof loadTaskStore>>
    try {
      store = await loadTaskStore(tasksPath)
    } catch {
      continue // missing/invalid task store — skip this project
    }
    for (const [id, task] of Object.entries(store.tasks)) {
      // Archived tasks are historical and must not mint new live edges on boot.
      if (task.workset === 'archive') continue

      // Carry every live-workset task; the projector decides which states become ACT/REVIEW
      // (only `blocked` → ACT, `done` → REVIEW). `ready`/`running`/`cancelled`
      // are inert there but cheap to pass through.
      // Line-2 for a task row: its title (or id when untitled/blank), clamped.
      const titleNotice = typeof task.title === 'string' ? clampNotice(task.title) : ''
      out.push({
        project: project.name,
        id,
        state: task.state,
        stateEnteredAt: typeof task.stateEnteredAt === 'string' ? task.stateEnteredAt : undefined,
        agents: normalizeAgents(task.agents ?? (task as { agent?: unknown }).agent),
        notice: titleNotice || clampNotice(id),
      })
    }
  }
  return out
}

/** For this long one read of the task files serves each pass. A signal of the watcher drops
 *  it at once. A change without a signal, as behind a link, shows at the first pass after
 *  this time, which can be the safety tick. */
const TASKS_REUSE_MS = 5_000
/** The watcher drops a change of a file within 50 ms of the one before. */
const TASKS_REREAD_MS = 100
let tasksRead: { tasks: Promise<LiveTask[]>; until: number } | null = null
let tasksReread: ReturnType<typeof setTimeout> | undefined

/** The live tasks of all projects, shared between the passes: do not change them. */
function readTasks(): Promise<LiveTask[]> {
  if (tasksRead && Date.now() < tasksRead.until) return tasksRead.tasks
  const read = { tasks: loadLiveTasks(), until: Date.now() + TASKS_REUSE_MS }
  tasksRead = read
  read.tasks.catch(() => { if (tasksRead === read) tasksRead = null })
  return read.tasks
}

function rereadTasks(): void {
  tasksRead = null
  void engine?.recompute()
}

async function readSessions(): Promise<LiveSession[]> {
  const projects = await loadProjects()
  const rows = await readAllSessionsFromStateFiles(projects)
  return rows.map((r) => ({
    project: r.project,
    name: r.name,
    sessionId: r.sessionId,
    status: r.status,
    statusEnteredAt: r.statusEnteredAt,
    exitCode: r.exitCode,
    blockReason: r.blockReason,
    idleReason: r.idleReason,
    spawnedBy: r.spawnedBy,
    parentSession: r.parentSession,
    userAt: r.userAt,
    notice: r.notice,
    ...(r.question && r.status === 'blocked' && { askedAt: r.question.at }),
    // It waits for the user although it goes on with its work.
    ...(r.question && r.status === 'processing' && { status: 'blocked', blockReason: 'question', statusEnteredAt: r.question.at, notice: r.question.text, workingSince: r.statusEnteredAt }),
  }))
}

async function readPins(): Promise<Record<string, Set<string>>> {
  const projects = await loadProjects()
  const out: Record<string, Set<string>> = {}
  for (const project of projects) {
    const pinned = await getPinnedSessions(project.name)
    if (pinned.length > 0) out[project.name] = new Set(pinned)
  }
  return out
}

/** Gather the global projection inputs straight from the filesystem and project
 *  the CURRENT attention snapshot (spec §4.1). Reuses the SAME readers the engine
 *  is wired with (sessions/tasks/pins/watermarks) plus the durable per-project
 *  event log, then calls the pure `projectAttention` — no engine state, no SSE,
 *  no edge detection. The attention routes call this to serve a cold mount; the
 *  engine's `attention` SSE push keeps the client fresh afterward (spec §2.1). */
export async function currentAttentionSnapshot(): Promise<AttentionSnapshot> {
  const [projects, sessions, tasks, pins, watermarks, dismissedActGen] = await Promise.all([
    listProjects(),
    readSessions(),
    readTasks(),
    readPins(),
    getUnreadWatermarks(),
    getDismissedActGenerations(),
  ])
  const events = await collectEvents(projects, { sessions, tasks }, readEvents)
  // The stored tombstones are passed as they are: the engine prunes the store.
  return projectAttention({ events, sessions, tasks, pins, watermarks, nowMs: Date.now(), dismissedActGen })
}

let engine: AttentionEngine | null = null

export const pushQueue = new PushQueue(currentAttentionSnapshot, deliverPush)

/** Construct + boot the singleton attention engine (called from startRuntime). */
export async function startAttentionEngine(): Promise<void> {
  if (engine) return
  engine = new AttentionEngine({
    readSessions,
    readTasks,
    readPins,
    renamePins: async (project, renames) => {
      if (await renamePinnedSessions(project, renames)) broadcastChange('ui-state:changed')
    },
    readWatermarks: getUnreadWatermarks,
    markSessionRead: async (key, readAt) => { await mergeUnreadWatermarks({ sessionReadAt: { [key]: readAt } }) },
    listProjects,
    readEvents,
    appendEvent,
    now: () => Date.now(),
    broadcast: (snapshot) => {
      pushQueue.onSnapshot(snapshot)
      broadcastAttention(snapshot)
    },
    onRenamed: (from, to) => pushQueue.rename(from, to),
    readDismissedActGen: getDismissedActGenerations,
    dismissActGen: addDismissedActGeneration,
    removeDismissedActGen: removeDismissedActGenerations,
  })
  await engine.start()
}

export function stopAttentionEngine(): void {
  engine?.stop()
  engine = null
  clearTimeout(tasksReread)
  tasksRead = null
  pushQueue.stop()
}

/** Triggers from the watchers / ui-state. A session or task trigger before the engine exists does nothing. */
export function notifyAttentionSessionChange(): void { void engine?.recompute() }
/** A task file or the list of projects changed. */
export function notifyAttentionTaskChange(): void {
  rereadTasks()
  clearTimeout(tasksReread)
  tasksReread = setTimeout(rereadTasks, TASKS_REREAD_MS)
}
export function notifyAttentionPinChange(): void { pushUiStateChange() }
/** Ack/clear advanced an unread watermark — recompute + push a fresh snapshot so
 *  the acting client (and every other) reflects the new read/clear state at once
 *  (F2). Called by the /ack and /clear routes after mergeUnreadWatermarks. */
export function notifyAttentionWatermarkChange(): void { pushUiStateChange() }

function pushUiStateChange(): void {
  if (engine) void engine.recompute()
  else void pushWithoutEngine().catch((err) => console.error('[attention] push failed:', err))
}

let lastChange = 0
/** The server answers before the engine starts, whose first pass then pushes too. */
async function pushWithoutEngine(): Promise<void> {
  const change = ++lastChange
  const snapshot = await currentAttentionSnapshot()
  if (!engine && change === lastChange) broadcastAttention(snapshot)
}
