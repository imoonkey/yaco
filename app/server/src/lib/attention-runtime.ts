import { join } from 'path'
import { TASKS_DIR } from 'yaco-cli/core/paths'
import { loadTaskStore } from 'yaco-cli/core/task'
import { clampNotice, readAsks, type Ask } from 'yaco-cli/core/agent'
import { loadProjects, type Project } from './projects'
import { resolveSessionSummaries, summaryEpoch } from './session-summary'
import { askParentSession, readAllSessionsFromStateFiles } from './agent'
import { getAllPinnedSessions, renamePinnedSessions, getUnreadWatermarks, mergeUnreadWatermarks, addDismissedActGeneration, getDismissedActGenerations, removeDismissedActGenerations } from './ui-state'
import { broadcastAttention, broadcastChange } from './notify'
import { deliverPush } from './web-push'
import { PushQueue } from './web-push/queue'
import { appendEvent, readEvents } from './eventsLog'
import { AttentionEngine, collectEvents } from './attention-engine'
import { findAsk, projectAttention, type AttentionSnapshot, type LiveSession, type LiveTask } from './attention-projection'

function normalizeAgents(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((a): a is string => typeof a === 'string')
  if (typeof raw === 'string' && raw) return [raw]
  return []
}

const listProjects = async (): Promise<string[]> => (await loadProjects()).map((p) => p.name)

async function loadProjectTasks({ name, path }: Project): Promise<LiveTask[]> {
  const store = await loadTaskStore(join(path, TASKS_DIR))
  return Object.entries(store.tasks).filter(([, task]) => task.workset !== 'archive').map(([id, task]) => ({
    project: name,
    id,
    state: task.state,
    stateEnteredAt: typeof task.stateEnteredAt === 'string' ? task.stateEnteredAt : undefined,
    agents: normalizeAgents(task.agents ?? (task as { agent?: unknown }).agent),
    notice: (typeof task.title === 'string' ? clampNotice(task.title) : '') || clampNotice(id),
  }))
}

interface KnownTasks { tasks: LiveTask[]; failed: boolean }
let knownTasks = new Map<string, KnownTasks>()

/** A store that cannot be read, as in a merge with conflicts, keeps its last tasks. */
async function loadLiveTasks(): Promise<LiveTask[]> {
  const read = new Map<string, KnownTasks>()
  for (const project of await loadProjects()) {
    try {
      read.set(project.name, { tasks: await loadProjectTasks(project), failed: false })
    } catch (err) {
      const last = knownTasks.get(project.name)
      if (!last?.failed) console.warn(`[attention] cannot read the tasks of ${project.name}:`, err)
      read.set(project.name, { tasks: last?.tasks ?? [], failed: true })
    }
  }
  knownTasks = read
  return [...read.values()].flatMap(({ tasks }) => tasks)
}

/** A signal of the watcher ends it at once. A change without a signal, as behind a link, shows at
 * the first pass after this time. */
const TASKS_REUSE_MS = 30_000
/** The watcher drops a change of a file within 50 ms of the one before. */
const TASKS_REREAD_MS = 100
let tasksRead: { tasks: Promise<LiveTask[]>; until: number } | null = null
let tasksReread: ReturnType<typeof setTimeout> | undefined

/** Shared between the passes: do not change them. */
function readTasks(): Promise<LiveTask[]> {
  if (tasksRead && Date.now() < tasksRead.until) return tasksRead.tasks
  const read = { tasks: loadLiveTasks(), until: Date.now() + TASKS_REUSE_MS }
  tasksRead = read
  read.tasks.catch(() => { if (tasksRead === read) tasksRead = null })
  return read.tasks
}

function rereadTasks(): void {
  tasksRead = null
  void engine?.wake()
}

const skippedAsks = new Set<string>()

/** The other rows of the bell must not go with a folder that cannot be read. */
async function readOpenAsks(): Promise<Ask[]> {
  try {
    return await readAsks(undefined, (path, reason) => {
      if (!skippedAsks.has(path)) console.warn(`[attention] skipped the question ${path}: ${reason}`)
      skippedAsks.add(path)
    })
  } catch (err) {
    console.warn('[attention] cannot read the open questions:', err)
    return []
  }
}

async function readSessions(): Promise<LiveSession[]> {
  const readEpoch = summaryEpoch()
  const projects = await loadProjects()
  const rows = await readAllSessionsFromStateFiles(projects)
  const [asks, tasks] = await Promise.all([readOpenAsks(), resolveSessionSummaries(rows.filter((r) => r.isNameMade), readEpoch)])
  return rows.map((r) => ({
    project: r.project,
    name: r.name,
    task: tasks.get(r.name),
    createdAt: r.createdAt,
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
    asks: asks.filter(({ sessionId }) => sessionId === r.sessionId),
    ...(r.question && r.status === 'blocked' && { askedAt: r.question.at }),
    ...(r.question && r.status === 'processing' && { status: 'blocked', blockReason: 'question', statusEnteredAt: r.question.at, notice: r.question.text, workingSince: r.statusEnteredAt }),
  }))
}

async function readPins(): Promise<Record<string, Set<string>>> {
  return Object.fromEntries([...await getAllPinnedSessions()].map(([project, names]) => [project, new Set(names)]))
}

export const readAttentionAsk = async (generation: string) => findAsk(await readSessions(), generation)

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
  return projectAttention({ events, sessions, tasks, pins, watermarks, nowMs: Date.now(), dismissedActGen, askedParent: engine?.askedParent() })
}

/** A task of a store that cannot be read is not gone. */
function removeDismissed(dead: Set<string>): Promise<void> {
  const unread = [...knownTasks].filter(([, { failed }]) => failed).map(([project]) => `task_blocked:${project}::`)
  return removeDismissedActGenerations([...dead].filter((generation) => !unread.some((prefix) => generation.startsWith(prefix))))
}

let engine: AttentionEngine | null = null

export const pushQueue = new PushQueue(currentAttentionSnapshot, deliverPush)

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
    askParent: askParentSession,
    broadcast: (snapshot) => {
      pushQueue.onSnapshot(snapshot)
      broadcastAttention(snapshot)
    },
    onRenamed: (from, to) => pushQueue.rename(from, to),
    readDismissedActGen: getDismissedActGenerations,
    dismissActGen: addDismissedActGeneration,
    removeDismissedActGen: removeDismissed,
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

export function notifyAttentionSessionChange(): void { void engine?.wake() }
export function notifyAttentionTaskChange(): void {
  rereadTasks()
  clearTimeout(tasksReread)
  tasksReread = setTimeout(rereadTasks, TASKS_REREAD_MS)
}
export function notifyAttentionPinChange(): void { pushUiStateChange() }
export function notifyAttentionWatermarkChange(): void { pushUiStateChange() }

function pushUiStateChange(): void {
  if (engine) void engine.wake()
  else void pushWithoutEngine().catch((err) => console.error('[attention] push failed:', err))
}

let lastChange = 0
async function pushWithoutEngine(): Promise<void> {
  const change = ++lastChange
  const snapshot = await currentAttentionSnapshot()
  if (!engine && change === lastChange) broadcastAttention(snapshot)
}
