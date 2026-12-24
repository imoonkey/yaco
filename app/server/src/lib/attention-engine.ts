/** Attention engine (Facet B producer — spec §5).
 *
 *  Stateful, change-driven producer that sits between the runtime state files
 *  and the pure projector. It keeps an in-memory cache of last-seen session
 *  statuses + task states, detects status/state EDGES on each recompute, appends
 *  each edge to the durable event log idempotently (so history survives even a
 *  self-resolving edge), then projects ACT(open)+REVIEW(unacked)+counts via the
 *  pure projector and pushes the snapshot over the `attention` SSE event.
 *
 *  Triggers: session fs-watch, task fs-watch, pin change (`ui-state:changed`),
 *  and a 60s safety tick. Owner/tier are computed at PROJECTION time, so a later
 *  pin reclassifies without re-minting an edge.
 *
 *  Boot reconciliation (R3): the engine cannot trust an empty cache to mean "no
 *  edges happened" — a crash/block while the server was down must surface. On
 *  startup it treats the current snapshot as truth for open ACT + current
 *  REVIEW, derives each generation id, and id-scans events.jsonl; missing events
 *  are appended idempotently. `interrupt` is true only for a genuinely new live
 *  edge observed after boot — never for a pre-existing/acked/boot-discovered
 *  condition.
 *
 *  Readers are injectable so unit tests drive the engine without fs.
 */

import { PENDING_SESSION_ID } from './constants'
import type { YacoEvent, EventInput } from './eventsLog'
import {
  ACT_TYPES,
  projectAttention,
  hiddenQuestions,
  openAndReviewGenerations,
  idleNotifiable,
  newsGenerations,
  newsToKeep,
  ownerClass,
  sessionGenerationId,
  taskGenerationId,
  workBelowEndedAt,
  type AttentionItem,
  type AttentionSnapshot,
  type AttentionSubject,
  type AttentionType,
  type EdgeMeta,
  type LiveSession,
  type LiveTask,
  type ProjectionInput,
  type Watermarks,
} from './attention-projection'

/** Hold a debounced session edge (`blocked`/`idle`) this long before appending +
 *  pushing, so a permission-then-auto-allow flicker — or an idle the user instantly
 *  continues — produces no item (spec §5.1, M11). Measured as `now − statusEnteredAt`
 *  and re-evaluated against the fresh snapshot each recompute; a wake timer only
 *  schedules that re-evaluation, it never appends. */
export const EDGE_DEBOUNCE_MS = 1_500
/** A session must have done at least this much real work — idle entry minus the
 *  start of its active span — before an idle transition produces a `session_idle`
 *  edge, so a near-instant / zero-work idle (a spurious or no-op turn) never
 *  notifies. A fixed duration (both ends parsed from status timestamps), so a
 *  trivial turn never drifts into one on a later tick (spec §11.3). Distinct from
 *  `EDGE_DEBOUNCE_MS`, which gates the idle DWELL (`now − statusEnteredAt`), not
 *  the work span — the two measure adjacent intervals and are not interchangeable. */
export const MIN_PROCESSING_MS = 1_500
/** 60s safety tick — a recompute backstop in case a watcher event is missed. */
export const SAFETY_TICK_MS = 60_000

/** A session is only finished when nothing below it worked for this long: the report of the
 *  last agent can still wake it. */
export const FINISHED_HOLD_MS = 15_000

/** An edge of a subject that the engine sees for the first time (a project is added, a
 *  task leaves the archive) is no news when it is older than this: no interrupt. */
export const OLD_EDGE_MS = 10 * 60_000

// ── Injectable dependencies (`attention-runtime` has the real ones) ─────────

export interface AttentionEngineDeps {
  readSessions: () => Promise<LiveSession[]>
  readTasks: () => Promise<LiveTask[]>
  /** project → pinned session names. */
  readPins: () => Promise<Record<string, Set<string>>>
  /** Pinned sessions of `project` have new names (old name → new name). */
  renamePins: (project: string, renames: ReadonlyMap<string, string>) => Promise<void>
  readWatermarks: () => Promise<Watermarks>
  /** `key` is `<project>::<session name>`. */
  markSessionRead: (key: string, readAt: number) => Promise<void>
  /** Distinct project ids that may carry events (so boot scans the right logs). */
  listProjects: () => Promise<string[]>
  readEvents: (projectId: string) => Promise<readonly YacoEvent[]>
  appendEvent: (projectId: string, input: EventInput) => Promise<YacoEvent>
  /** Per-generation ACT dismiss tombstones (`ui-state/dismissed-act-generations.json`). */
  readDismissedActGen: () => Promise<Set<string>>
  dismissActGen: (generation: string) => Promise<void>
  /** The generation of a session that has another name now. Before its snapshot. */
  onRenamed: (from: string, to: string) => void
  /** Remove proven-dead tombstones under the store lock (subtract from CURRENT
   *  on-disk set), so a concurrent `/dismiss` add of a still-live id is preserved. */
  removeDismissedActGen: (dead: Set<string>) => Promise<void>
  broadcast: (snapshot: AttentionSnapshot) => void
  now: () => number
}

// ── Edge cache ───────────────────────────────────────────────────────────────

interface SessionCacheEntry {
  sessionId?: string
  status: LiveSession['status']
  statusEnteredAt?: string
  /** ms the session entered the FIRST active status (see `isActive`) of its
   *  current active span — carried across the span and into idle so the
   *  MIN_PROCESSING work-duration gate is fixed at idle entry. Undefined in any
   *  other status. */
  activeSince?: number
}

const EDGE_OF_STATUS: Partial<Record<LiveSession['status'], 'session_idle' | 'session_blocked' | 'session_crashed'>> = {
  idle: 'session_idle', blocked: 'session_blocked', crashed: 'session_crashed',
}

interface TaskCacheEntry {
  state: LiveTask['state']
  stateEnteredAt?: string
}

function sKey(project: string, name: string): string {
  return `${project}::${name}`
}

/** Stays when the session gets another name. */
const sessionKeyOf = (s: LiveSession): string => s.sessionId ?? sKey(s.project, s.name)

/** In a turn. A block with the reason `trust`, or with none, is a startup screen. */
function isActive({ status, blockReason }: LiveSession): boolean {
  return status === 'processing' || (status === 'blocked' && blockReason !== undefined && blockReason !== 'trust')
}

function cacheEntry(prev: SessionCacheEntry | undefined, s: LiveSession, now: number): SessionCacheEntry {
  const { sessionId, status, statusEnteredAt } = s
  let activeSince = status === 'idle' ? prev?.activeSince : undefined
  if (isActive(s)) {
    const since = Date.parse(s.workingSince ?? statusEnteredAt ?? '')
    activeSince = (prev?.status === 'idle' ? undefined : prev?.activeSince) ?? (Number.isFinite(since) ? since : now)
  }
  return { sessionId, status, statusEnteredAt, activeSince }
}

/** True when an idle session's turn did ≥ MIN_PROCESSING of real work: idle entry
 *  minus the start of its active span. Both ends are fixed status timestamps, so
 *  this never drifts true on a later tick. Requires a parseable idle
 *  `statusEnteredAt` and a known active span. */
function idleIsRealWork(s: LiveSession, activeSince: number | undefined): boolean {
  if (activeSince === undefined) return false
  const idleAt = Date.parse(s.statusEnteredAt ?? '')
  return Number.isFinite(idleAt) && idleAt - activeSince >= MIN_PROCESSING_MS
}

/** The events of each known project, and of each project that a live subject names. */
export async function collectEvents(
  projects: string[],
  { sessions, tasks }: Pick<ProjectionInput, 'sessions' | 'tasks'>,
  read: AttentionEngineDeps['readEvents'],
): Promise<YacoEvent[]> {
  const ids = new Set([...projects, ...sessions.map((s) => s.project), ...tasks.map((t) => t.project)])
  return (await Promise.all([...ids].map((id) => read(id)))).flat()
}

// ── Engine ───────────────────────────────────────────────────────────────────

export class AttentionEngine {
  private deps: AttentionEngineDeps
  private sessionCache = new Map<string, SessionCacheEntry>()
  private taskCache = new Map<string, TaskCacheEntry>()
  /** Generations that already exist durably (event present or acked) → no toast. */
  private knownGenerations = new Set<string>()
  /** Generations whose edge we appended live in THIS run and that did not interrupt
   *  yet. An ACT can wait here: its parent agent can still give it up to the user. So can the
   *  idle of a session whose agents still work. */
  private liveEdgeGenerations = new Map<string, AttentionType>()
  /** The message of the user (`userAt`) after which a session was reported as finished. */
  private finishedFor = new Map<string, string>()
  private booted = false
  private recomputeInFlight = false
  private recomputeQueued = false
  private safetyTimer: ReturnType<typeof setInterval> | null = null
  /** Per-session one-shot timers that only trigger a recompute after the debounce
   *  window — they never append. The append decision is made in `detectEdges`
   *  against the fresh snapshot. */
  private wakeTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(deps: AttentionEngineDeps) {
    this.deps = deps
  }

  /** Start the engine: boot reconciliation + safety tick. */
  async start(): Promise<void> {
    await this.boot()
    this.safetyTimer = setInterval(() => void this.recompute(), SAFETY_TICK_MS)
    this.safetyTimer.unref?.()
    if (this.recomputeQueued) void this.recompute()
  }

  stop(): void {
    if (this.safetyTimer) { clearInterval(this.safetyTimer); this.safetyTimer = null }
    for (const t of this.wakeTimers.values()) clearTimeout(t)
    this.wakeTimers.clear()
  }

  // ── Boot reconciliation (R3) ───────────────────────────────────────────────

  /** Treat the current snapshot as truth for open ACT + current REVIEW; ensure
   *  each generation's event exists; seed caches; mark every
   *  boot-discovered generation as known so it surfaces without re-toasting. */
  private async boot(): Promise<void> {
    const snapshot = await this.readSnapshot()

    // Seed caches so the first live recompute diffs against the boot truth (no
    // phantom edges from an empty cache).
    for (const s of snapshot.sessions) {
      this.sessionCache.set(sKey(s.project, s.name), cacheEntry(undefined, s, snapshot.nowMs))
    }
    for (const t of snapshot.tasks) {
      this.taskCache.set(sKey(t.project, t.id), { state: t.state, stateEnteredAt: t.stateEnteredAt })
    }

    for (const cond of openAndReviewGenerations(snapshot)) {
      await this.appendEdge(cond.subject.project, cond.type, cond.generation, cond.subject, cond.meta, cond.tsMs)
      this.knownGenerations.add(cond.generation)
    }

    try { await this.project(snapshot) } finally { this.booted = true }
  }

  // ── Recompute (change-driven edge detection) ────────────────────────────────

  /** Read the snapshot, diff vs cache to find edges, debounce per tier, append
   *  edges idempotently, then project + push. Serialized: a trigger during the
   *  boot or an in-flight recompute coalesces into one trailing run. */
  async recompute(): Promise<void> {
    if (!this.booted || this.recomputeInFlight) { this.recomputeQueued = true; return }
    this.recomputeInFlight = true
    try {
      do {
        this.recomputeQueued = false
        try {
          const snapshot = await this.readSnapshot()
          await this.detectEdges(snapshot)
          await this.detectFinished(snapshot)
          await this.project(snapshot)
        } catch (err) {
          if (!this.recomputeQueued) throw err
          console.error('[attention] pass failed, the queued one runs:', err)
        }
      } while (this.recomputeQueued)
    } finally {
      this.recomputeInFlight = false
    }
  }

  private async readSnapshot(): Promise<ProjectionInput> {
    const [sessions, tasks, pins, watermarks, storedDismissed] = await Promise.all([
      this.deps.readSessions(),
      this.deps.readTasks(),
      this.deps.readPins(),
      this.deps.readWatermarks(),
      this.deps.readDismissedActGen(),
    ])
    // nowMs flows to project() and boot via the returned input so the
    // pure projector reads no wall clock. Prune the tombstone store
    // to the conditions still live in rawAct each recompute (keeps it bounded).
    const input = await this.followRenames({
      sessions, tasks, pins: await this.movePins(sessions, pins), watermarks, events: [], nowMs: this.deps.now(), dismissedActGen: storedDismissed,
    })
    const dismissedActGen = await this.pruneDismissedToLive(input, input.dismissedActGen)
    return { ...input, dismissedActGen }
  }

  /** Drop every tombstone whose ACT condition is no longer live in `rawAct` (a
   *  resolved condition can never recur under the same generation id) and return
   *  the still-live subset for this recompute's projection. Computes the DEAD set
   *  explicitly from what it read and removes ONLY those under the store lock — it
   *  never overwrites the whole set — so a concurrent `/dismiss` add of a
   *  still-live generation (never in `dead`) is preserved. Reuses the projector's
   *  `openAndReviewGenerations` so "what is live" has a single source of truth. */
  private async pruneDismissedToLive(input: ProjectionInput, stored: Set<string>): Promise<Set<string>> {
    if (stored.size === 0) return stored
    const liveActGenerations = new Set(
      openAndReviewGenerations(input)
        .filter((c) => ACT_TYPES.has(c.type))
        .map((c) => c.generation)
        .concat(hiddenQuestions(input.sessions)),
    )
    const dead = new Set<string>()
    const pruned = new Set<string>()
    for (const gen of stored) {
      if (liveActGenerations.has(gen)) pruned.add(gen)
      else dead.add(gen)
    }
    if (dead.size > 0) await this.deps.removeDismissedActGen(dead)
    return pruned
  }

  /** A pinned session under a new name keeps its pin, once its old state file is gone. The
   *  id decides, so a new session with the old name gets no pin. */
  private async movePins(sessions: LiveSession[], pins: Record<string, Set<string>>): Promise<Record<string, Set<string>>> {
    const moved = { ...pins }
    for (const [project, names] of Object.entries(pins)) {
      const live = sessions.filter(s => s.project === project)
      const renames = new Map<string, string>()
      for (const name of names) {
        const before = this.sessionCache.get(sKey(project, name))
        if (!before?.sessionId) continue
        const same = live.filter(s => s.sessionId === before.sessionId
          && (s.sessionId !== PENDING_SESSION_ID || s.statusEnteredAt === before.statusEnteredAt))
        if (same.length > 0 && !same.some(s => s.name === name)) renames.set(name, same[0]!.name)
      }
      if (renames.size === 0) continue
      await this.deps.renamePins(project, renames)
      moved[project] = new Set([...names].map(name => renames.get(name) ?? name))
    }
    return moved
  }

  /** A session under a new name keeps its edge, which is no news, its read mark and its
   *  dismissal. */
  private async followRenames<T extends ProjectionInput & { dismissedActGen: Set<string> }>(snapshot: T): Promise<T> {
    const sessionReadAt = { ...snapshot.watermarks.sessionReadAt }
    const dismissedActGen = new Set(snapshot.dismissedActGen)
    for (const s of snapshot.sessions) {
      const key = sKey(s.project, s.name)
      if (this.sessionCache.has(key) || !s.sessionId || !s.statusEnteredAt) continue
      const old = [...this.sessionCache].find(([oldKey, entry]) => oldKey.startsWith(`${s.project}::`)
        && entry.sessionId === s.sessionId && entry.status === s.status && entry.statusEnteredAt === s.statusEnteredAt)
      if (!old) continue
      const [oldKey, entry] = old
      const readAt = sessionReadAt[oldKey]
      if (readAt !== undefined) {
        await this.deps.markSessionRead(key, readAt)
        sessionReadAt[key] = Math.max(readAt, sessionReadAt[key] ?? 0)
      }
      const oldName = oldKey.slice(s.project.length + 2)
      for (const { id, ts, kind, payload } of newsToKeep(await this.deps.readEvents(s.project), { ...s, name: oldName })) {
        const generation = id.replace(`::${oldName}:`, `::${s.name}:`)
        await this.deps.appendEvent(s.project, { id: generation, ts, kind, sessionId: s.name, payload: { ...payload, sessionName: s.name } })
        this.knownGenerations.add(generation)
      }
      const type = EDGE_OF_STATUS[s.status]
      if (type) {
        const from = sessionGenerationId(type, s.project, oldName, s.statusEnteredAt)
        const to = sessionGenerationId(type, s.project, s.name, s.statusEnteredAt)
        if (dismissedActGen.has(from)) {
          await this.deps.dismissActGen(to)
          dismissedActGen.add(to)
        }
        if (this.knownGenerations.has(from)) {
          this.knownGenerations.add(to)
          await this.appendSessionEdge(type, s, snapshot.nowMs)
          this.deps.onRenamed(from, to)
        }
      }
      this.sessionCache.set(key, entry)
    }
    return { ...snapshot, watermarks: { ...snapshot.watermarks, sessionReadAt }, dismissedActGen }
  }

  /** Diff the live snapshot vs the cache and produce durable edge events. */
  private async detectEdges(snapshot: ProjectionInput): Promise<void> {
    const now = this.deps.now()
    const liveSessionKeys = new Set<string>()

    for (const s of snapshot.sessions) {
      const key = sKey(s.project, s.name)
      liveSessionKeys.add(key)
      const prev = this.sessionCache.get(key)

      const entry = cacheEntry(prev, s, now)

      // ── Crash edge — immediate, never debounced ─────────────────────────────
      if (s.status === 'crashed' && s.statusEnteredAt
        && (prev?.status !== 'crashed' || prev.statusEnteredAt !== s.statusEnteredAt)) {
        await this.appendSessionEdge('session_crashed', s, now, !prev)
      }

      // ── Debounced session edge — blocked + idle ─────────────────────────────
      // One mechanism: append once the session has held the same statusEnteredAt
      // generation for ≥ EDGE_DEBOUNCE_MS. Idle additionally requires a fixed
      // ≥MIN_PROCESSING work span (idle entry − active span start).
      const debounced: 'session_blocked' | 'session_idle' | null =
        s.status === 'blocked' ? 'session_blocked'
        : s.status === 'idle' && idleNotifiable(s) && idleIsRealWork(s, entry.activeSince) ? 'session_idle'
        : null
      if (debounced && s.statusEnteredAt) await this.evaluateDebouncedEdge(key, debounced, s, now)
      else this.clearWakeTimer(key)

      // Commit the cache LAST: an append above that throws leaves the prior
      // generation uncached, so the edge is retried on the next recompute rather
      // than swallowed (e.g. a crash whose event write failed).
      this.sessionCache.set(key, entry)
    }

    // Prune sessions that disappeared (frees the cache + any wake timer).
    for (const key of [...this.sessionCache.keys()]) {
      if (!liveSessionKeys.has(key)) { this.sessionCache.delete(key); this.clearWakeTimer(key) }
    }

    // ── Task edges — immediate ──────────────────────────────────────────────
    const liveTaskKeys = new Set<string>()
    for (const t of snapshot.tasks) {
      const key = sKey(t.project, t.id)
      liveTaskKeys.add(key)
      const prev = this.taskCache.get(key)
      const changed = !prev || prev.state !== t.state || prev.stateEnteredAt !== t.stateEnteredAt
      if (changed && t.stateEnteredAt) {
        if (t.state === 'done') await this.appendTaskEdge('task_done', t, now, !prev)
        else if (t.state === 'blocked') await this.appendTaskEdge('task_blocked', t, now, !prev)
      }
      this.taskCache.set(key, { state: t.state, stateEnteredAt: t.stateEnteredAt })
    }
    for (const key of [...this.taskCache.keys()]) {
      if (!liveTaskKeys.has(key)) this.taskCache.delete(key)
    }
  }

  // ── Debounced session edge (blocked + idle) ─────────────────────────────────

  /** Append `type` once the session has held the same `statusEnteredAt` generation
   *  for ≥ EDGE_DEBOUNCE_MS, evaluated against the FRESH snapshot `s`. A wake timer
   *  only schedules the re-evaluation (`recompute`); it never appends from cache.
   *  A non-finite OR future-dated `statusEnteredAt` is anomalous (you can't enter a
   *  status in the future) → fail open (append now) rather than parking a wake loop
   *  that re-arms until wall time catches up. Idle never reaches here on a bad
   *  timestamp because `idleIsRealWork` already screened it out. */
  private async evaluateDebouncedEdge(
    key: string,
    type: 'session_blocked' | 'session_idle',
    s: LiveSession,
    now: number,
  ): Promise<void> {
    const generation = sessionGenerationId(type, s.project, s.name, s.statusEnteredAt!)
    // Already durably recorded — appended live this run OR boot-discovered. The
    // edge exists; re-evaluating would re-append (idempotent no-op) and re-arm a
    // wake timer every tick forever. Stop here: no re-append, no wake-loop, no
    // second interrupt.
    if (this.liveEdgeGenerations.has(generation) || this.knownGenerations.has(generation)) {
      this.clearWakeTimer(key)
      return
    }
    const enteredMs = Date.parse(s.statusEnteredAt!)
    const elapsed = Number.isFinite(enteredMs) && enteredMs <= now ? now - enteredMs : EDGE_DEBOUNCE_MS
    if (elapsed >= EDGE_DEBOUNCE_MS) {
      this.clearWakeTimer(key)
      await this.appendSessionEdge(type, s, now)
    } else {
      this.ensureWakeTimer(key, EDGE_DEBOUNCE_MS - elapsed)
    }
  }

  /** Schedule a single recompute after `ms` so the debounce gate is re-evaluated
   *  against a fresh snapshot. `ms` is always within (0, EDGE_DEBOUNCE_MS] at the
   *  call site (elapsed is clamped non-negative); the timer ONLY triggers recompute. */
  private ensureWakeTimer(key: string, ms: number): void {
    if (this.wakeTimers.has(key)) return
    const timer = setTimeout(() => { this.wakeTimers.delete(key); void this.recompute() }, Math.max(0, ms))
    timer.unref?.()
    this.wakeTimers.set(key, timer)
  }

  private clearWakeTimer(key: string): void {
    const t = this.wakeTimers.get(key)
    if (t) { clearTimeout(t); this.wakeTimers.delete(key) }
  }

  // ── Edge append (idempotent; marks the generation as a live edge → toast) ───

  private async appendSessionEdge(
    type: 'session_idle' | 'session_blocked' | 'session_crashed',
    s: LiveSession,
    nowMs: number,
    firstSeen = false,
    finished?: true,
  ): Promise<void> {
    const generation = sessionGenerationId(type, s.project, s.name, s.statusEnteredAt!)
    // Record the edge-time owner for FYI history fallback; the projector
    // recomputes owner with LIVE pins, so a later pin still reclassifies.
    const owner = ownerClass(s, false)
    const tsMs = Date.parse(s.statusEnteredAt!) || nowMs
    await this.appendEdge(
      s.project,
      type,
      generation,
      { kind: 'session', project: s.project, sessionName: s.name },
      { exitCode: s.exitCode, blockReason: s.blockReason, owner, notice: s.notice, userAt: s.userAt, finished },
      tsMs,
    )
    this.noteEdge(type, generation, firstSeen && nowMs - tsMs > OLD_EDGE_MS)
  }

  private async appendTaskEdge(
    type: 'task_done' | 'task_blocked',
    t: LiveTask,
    nowMs: number,
    firstSeen: boolean,
  ): Promise<void> {
    const generation = taskGenerationId(type, t.project, t.id, t.stateEnteredAt!)
    const tsMs = Date.parse(t.stateEnteredAt!) || nowMs
    await this.appendEdge(
      t.project,
      type,
      generation,
      { kind: 'task', project: t.project, taskId: t.id, sessionNames: t.agents },
      { agents: t.agents, notice: t.notice },
      tsMs,
    )
    this.noteEdge(type, generation, firstSeen && nowMs - tsMs > OLD_EDGE_MS)
  }

  private noteEdge(type: AttentionType, generation: string, old: boolean): void {
    if (old) this.knownGenerations.add(generation)
    if (!this.knownGenerations.has(generation)) this.liveEdgeGenerations.set(generation, type)
  }

  private async appendEdge(
    projectId: string,
    type: AttentionType,
    generation: string,
    subject: AttentionSubject,
    meta: EdgeMeta,
    tsMs: number,
  ): Promise<void> {
    await this.deps.appendEvent(projectId, {
      id: generation,
      ts: new Date(tsMs).toISOString(),
      kind: type,
      ...(subject.kind === 'session'
        ? { sessionId: subject.sessionName, payload: { sessionName: subject.sessionName, ...meta } }
        : { taskId: subject.taskId, payload: { taskId: subject.taskId, agents: subject.sessionNames, ...meta } }),
    })
  }

  // ── Project + push ──────────────────────────────────────────────────────────

  /** Build the snapshot from the live inputs + the durable events of every
   *  project that has any live/known subject, set interrupt flags, and push. */
  private async project(snapshot: ProjectionInput): Promise<void> {
    const events = await collectEvents(await this.deps.listProjects(), snapshot, this.deps.readEvents)
    const projected = projectAttention({ ...snapshot, events })

    // Interrupt = a genuinely new live edge observed THIS run (not boot-discovered, not
    // old), one time, that is worth it.
    const surfaced = new Set<string>()
    for (const item of projected.needsYou) {
      item.interrupt = this.liveEdgeGenerations.has(item.generation)
      surfaced.add(item.generation)
    }
    const waiting = this.markNews(snapshot, projected.ready, newsGenerations(events))
    for (const [generation, type] of this.liveEdgeGenerations) {
      if (waiting.has(generation) || (!surfaced.has(generation) && ACT_TYPES.has(type))) continue
      this.liveEdgeGenerations.delete(generation)
      this.knownGenerations.add(generation)
    }

    this.deps.broadcast(projected)
  }

  /** Set `interrupt` on the rows that tell the user something new: an answer, a question, or
   *  the first time after a message of the user that all the work is over. Returns the idle
   *  generations that can still become that. */
  private markNews(snapshot: ProjectionInput, ready: AttentionItem[], news: Set<string>): Set<string> {
    const waiting = new Set<string>()
    for (const row of ready) {
      row.interrupt = news.has(row.generation) && this.liveEdgeGenerations.has(row.generation)
    }
    const rows = new Map(ready.map((item) => [item.generation, item]))
    for (const s of snapshot.sessions) {
      if (s.status !== 'idle' || !s.statusEnteredAt || !s.userAt) continue
      if (ownerClass(s, snapshot.pins[s.project]?.has(s.name) ?? false) !== 'OWNED') continue
      const generation = sessionGenerationId('session_idle', s.project, s.name, s.statusEnteredAt)
      const isLive = this.liveEdgeGenerations.has(generation)
      if (!isLive && this.booted) continue
      const endedAt = workBelowEndedAt(s.name, snapshot.sessions)
      if (endedAt === null) continue // `detectFinished` tells it later.
      const id = sessionKeyOf(s)
      const holdMs = endedAt + FINISHED_HOLD_MS - snapshot.nowMs
      if (holdMs > 0) {
        if (!isLive || news.has(generation) || this.finishedFor.get(id) === s.userAt) continue
        waiting.add(generation)
        this.ensureWakeTimer(`finished:${id}`, holdMs)
        continue
      }
      const row = rows.get(generation)
      if (row && isLive && this.finishedFor.get(id) !== s.userAt) row.interrupt = true
      this.finishedFor.set(id, s.userAt)
    }
    return waiting
  }

  /** The last agent below an idle session ended and did not wake it: that is an edge of its
   *  own, because the user can have read the text of the session before. */
  private async detectFinished(snapshot: ProjectionInput): Promise<void> {
    for (const s of snapshot.sessions) {
      if (s.status !== 'idle' || !idleNotifiable(s) || !s.statusEnteredAt || !s.userAt) continue
      const id = sessionKeyOf(s)
      if (this.finishedFor.get(id) === s.userAt) continue
      if (ownerClass(s, snapshot.pins[s.project]?.has(s.name) ?? false) !== 'OWNED') continue
      const endedAt = workBelowEndedAt(s.name, snapshot.sessions)
      if (endedAt === null || endedAt <= Date.parse(s.statusEnteredAt)) continue
      const age = snapshot.nowMs - endedAt
      if (age < FINISHED_HOLD_MS) {
        this.ensureWakeTimer(`finished:${id}`, FINISHED_HOLD_MS - age)
        continue
      }
      if (age < OLD_EDGE_MS) await this.appendSessionEdge('session_idle', { ...s, statusEnteredAt: new Date(endedAt).toISOString() }, snapshot.nowMs, false, true)
      this.finishedFor.set(id, s.userAt)
    }
  }
}
