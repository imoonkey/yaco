/** -> See: doc/main/app/ui/notifications.md */

import type { YacoEvent, EventInput } from './eventsLog'
import {
  ACT_TYPES,
  projectAttention,
  hiddenQuestions,
  openAndReviewGenerations,
  canDecide,
  idleNotifiable,
  alertGenerations,
  newsToKeep,
  ownerClass,
  parentOf,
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

export const EDGE_DEBOUNCE_MS = 1_500
export const MIN_PROCESSING_MS = 1_500
export const SAFETY_TICK_MS = 60_000
export const RETRY_MS = 5_000

export const FINISHED_HOLD_MS = 15_000

const REFUSED_AFTER_MS = 2 * 60_000
/** Claude refuses some requests itself after 2 minutes, so the user needs a part of that. */
export const ASK_PARENT_MS = 60_000

export const OLD_EDGE_MS = 10 * 60_000

export interface AttentionEngineDeps {
  readSessions: () => Promise<LiveSession[]>
  readTasks: () => Promise<LiveTask[]>
  readPins: () => Promise<Record<string, Set<string>>>
  renamePins: (project: string, renames: ReadonlyMap<string, string>) => Promise<void>
  readWatermarks: () => Promise<Watermarks>
  markSessionRead: (key: string, readAt: number) => Promise<void>
  listProjects: () => Promise<string[]>
  readEvents: (projectId: string) => Promise<readonly YacoEvent[]>
  appendEvent: (projectId: string, input: EventInput) => Promise<YacoEvent>
  readDismissedActGen: () => Promise<Set<string>>
  dismissActGen: (generation: string) => Promise<void>
  /** Call it before the snapshot with the new name. */
  onRenamed: (from: string, to: string) => void
  /** Subtracts from the set on disk, so that a `/dismiss` at the same time is not lost. */
  removeDismissedActGen: (dead: Set<string>) => Promise<void>
  broadcast: (snapshot: AttentionSnapshot) => void
  now: () => number
  /** Tell the parent of this session about its permission request. False: it was not told. */
  askParent: (sessionName: string) => Promise<boolean>
}

interface SessionCacheEntry {
  sessionId?: string
  status: LiveSession['status']
  statusEnteredAt?: string
  activeSince?: number
  /** The idle before the present work. A `/compact` ends in that one. */
  idleBefore?: SessionCacheEntry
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

const sessionKeyOf = (s: LiveSession): string => s.sessionId ?? sKey(s.project, s.name)

function isActive({ status, blockReason }: LiveSession): boolean {
  return status === 'processing' || (status === 'blocked' && blockReason !== undefined && blockReason !== 'trust')
}

function cacheEntry(prev: SessionCacheEntry | undefined, s: LiveSession, now: number): SessionCacheEntry {
  const { sessionId, status, statusEnteredAt } = s
  const idleBefore = prev?.status === 'idle' ? prev : prev?.idleBefore
  const isSameIdle = idleBefore?.statusEnteredAt === statusEnteredAt
  let activeSince = status === 'idle' ? (isSameIdle ? idleBefore : prev)?.activeSince : undefined
  if (isActive(s)) {
    const since = Date.parse(s.workingSince ?? statusEnteredAt ?? '')
    activeSince = (prev?.status === 'idle' ? undefined : prev?.activeSince) ?? (Number.isFinite(since) ? since : now)
  }
  return { sessionId, status, statusEnteredAt, activeSince, idleBefore: idleBefore && { ...idleBefore, idleBefore: undefined } }
}

/** The run of a schedule can end at once, such as one that is not signed in. */
const isEndOfRun = (s: LiveSession): boolean => s.spawnedBy === 'schedule' && !s.userAt && s.notice !== undefined

function idleIsRealWork(s: LiveSession, activeSince: number | undefined): boolean {
  if (isEndOfRun(s)) return true
  if (activeSince === undefined) return false
  const idleAt = Date.parse(s.statusEnteredAt ?? '')
  return Number.isFinite(idleAt) && idleAt - activeSince >= MIN_PROCESSING_MS
}

export async function collectEvents(
  projects: string[],
  { sessions, tasks }: Pick<ProjectionInput, 'sessions' | 'tasks'>,
  read: AttentionEngineDeps['readEvents'],
): Promise<YacoEvent[]> {
  const ids = new Set([...projects, ...sessions.map((s) => s.project), ...tasks.map((t) => t.project)])
  return (await Promise.all([...ids].map((id) => read(id)))).flat()
}

export class AttentionEngine {
  private deps: AttentionEngineDeps
  private sessionCache = new Map<string, SessionCacheEntry>()
  /** The start (`createdAt`) of each session, under each name that it has or had. Also of one that
   * is not in the list: one pass can miss a live session. */
  private startByName = new Map<string, string>()
  private taskCache = new Map<string, TaskCacheEntry>()
  private knownGenerations = new Set<string>()
  private liveEdgeGenerations = new Map<string, AttentionType>()
  /** The permission requests that a parent has now, and until when. Only in memory: after a restart
   * they go to the user. */
  private askedUntil = new Map<string, number>()
  private finishedFor = new Map<string, string>()
  private booted = false
  private lastFailure = ''
  private recomputeInFlight = false
  private recomputeQueued = false
  private safetyTimer: ReturnType<typeof setInterval> | null = null
  private wakeTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(deps: AttentionEngineDeps) {
    this.deps = deps
  }

  async start(): Promise<void> {
    this.safetyTimer = setInterval(() => void this.wake(), SAFETY_TICK_MS)
    this.safetyTimer.unref?.()
    await this.wake()
  }

  stop(): void {
    if (this.safetyTimer) { clearInterval(this.safetyTimer); this.safetyTimer = null }
    for (const t of this.wakeTimers.values()) clearTimeout(t)
    this.wakeTimers.clear()
  }

  private async boot(): Promise<void> {
    const snapshot = await this.readSnapshot()

    // Else the first recompute sees each session as an edge.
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
    for (const s of snapshot.sessions) if (this.wasWithParent(s, snapshot)) {
      const generation = sessionGenerationId('session_blocked', s.project, s.name, s.statusEnteredAt!)
      this.knownGenerations.delete(generation)
      this.liveEdgeGenerations.set(generation, 'session_blocked')
    }

    try { await this.project(snapshot) } finally { this.booted = true }
  }

  /** The server before this one can have left it to the parent and told nobody, so it interrupts:
   * one alert too many is better than none. */
  private wasWithParent(s: LiveSession, { pins, nowMs }: ProjectionInput): boolean {
    return s.status === 'blocked' && s.blockReason === 'permission' && s.statusEnteredAt !== undefined
      && ownerClass(s, pins[s.project]?.has(s.name) ?? false) === 'DELEGATED'
      && nowMs - Date.parse(s.statusEnteredAt) < REFUSED_AFTER_MS
  }

  async recompute(): Promise<void> {
    if (!this.safetyTimer || this.recomputeInFlight) { this.recomputeQueued = true; return }
    this.recomputeInFlight = true
    try {
      do {
        this.recomputeQueued = false
        try {
          if (this.booted) await this.pass()
          else await this.boot()
          this.lastFailure = ''
        } catch (err) {
          if (!this.recomputeQueued) {
            this.ensureWakeTimer('retry', RETRY_MS)
            throw err
          }
          this.logNew(err)
        }
      } while (this.recomputeQueued)
    } finally {
      this.recomputeInFlight = false
    }
  }

  private async pass(): Promise<void> {
    const snapshot = await this.readSnapshot()
    await this.detectEdges(snapshot)
    await this.detectFinished(snapshot)
    await this.project(snapshot)
  }

  private async readSnapshot(): Promise<ProjectionInput> {
    const [sessions, tasks, pins, watermarks, storedDismissed] = await Promise.all([
      this.deps.readSessions(),
      this.deps.readTasks(),
      this.deps.readPins(),
      this.deps.readWatermarks(),
      this.deps.readDismissedActGen(),
    ])
    const input = await this.followRenames({
      sessions, tasks, pins: await this.movePins(sessions, pins), watermarks, events: [], nowMs: this.deps.now(), dismissedActGen: storedDismissed,
    })
    const dismissedActGen = await this.pruneDismissedToLive(input, input.dismissedActGen)
    return { ...input, dismissedActGen }
  }

  askedParent(): ReadonlySet<string> {
    const now = this.deps.now()
    return new Set([...this.askedUntil].filter(([, until]) => now < until).map(([generation]) => generation))
  }

  /** From the first look, so that the bell does not show it before the parent is asked. */
  private holdForParent(s: LiveSession, generation: string, snapshot: ProjectionInput, now: number): void {
    const isOwned = ownerClass(s, snapshot.pins[s.project]?.has(s.name) ?? false) === 'OWNED'
    if (this.askedUntil.has(generation) || s.blockReason !== 'permission' || isOwned || !canDecide(parentOf(s, snapshot.sessions))) return
    this.hold(generation, now + ASK_PARENT_MS, now)
  }

  private hold(generation: string, until: number, now: number): void {
    this.askedUntil.set(generation, until)
    this.ensureWakeTimer(`asked:${generation}`, until - now)
  }

  /** Not awaited by the pass: the message can take seconds. */
  private askParent(s: LiveSession, generation: string): void {
    if (!this.askedUntil.has(generation)) return
    this.deps.askParent(s.name)
      .catch((err: Error) => { console.error(`[attention] cannot ask the parent of ${s.name}: ${err.message}`); return false })
      .then((told) => {
        if (told) return
        this.askedUntil.delete(generation)
        this.clearWakeTimer(`asked:${generation}`)
        return this.recompute()
      })
      .catch((err) => this.logNew(err))
  }

  /** Remove only the dead ones: a `/dismiss` can add a live one at the same time. */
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

  /** Only when the old state file is gone. Earlier names count too: a pin can be stored after the
   * rename. */
  private async movePins(sessions: LiveSession[], pins: Record<string, Set<string>>): Promise<Record<string, Set<string>>> {
    const moved = { ...pins }
    for (const [project, names] of Object.entries(pins)) {
      const renames = new Map<string, string>()
      for (const name of names) {
        const start = this.startByName.get(name)
        const same = sessions.filter(s => start && s.createdAt === start)
        if (same.length > 0 && !same.some(s => s.name === name)) renames.set(name, same[0]!.name)
      }
      if (renames.size === 0) continue
      await this.deps.renamePins(project, renames)
      moved[project] = new Set([...names].map(name => renames.get(name) ?? name))
    }
    for (const s of sessions) if (s.createdAt) this.startByName.set(s.name, s.createdAt)
    return moved
  }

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
        const until = this.askedUntil.get(from)
        if (until !== undefined) this.hold(to, until, snapshot.nowMs)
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

  private async detectEdges(snapshot: ProjectionInput): Promise<void> {
    const now = this.deps.now()
    const liveSessionKeys = new Set<string>()

    for (const s of snapshot.sessions) {
      const key = sKey(s.project, s.name)
      liveSessionKeys.add(key)
      const prev = this.sessionCache.get(key)

      const entry = cacheEntry(prev, s, now)

      if (s.status === 'crashed' && s.statusEnteredAt
        && (prev?.status !== 'crashed' || prev.statusEnteredAt !== s.statusEnteredAt)) {
        await this.appendSessionEdge('session_crashed', s, now, !prev)
      }

      const debounced: 'session_blocked' | 'session_idle' | null =
        s.status === 'blocked' ? 'session_blocked'
        : s.status === 'idle' && idleNotifiable(s) && idleIsRealWork(s, entry.activeSince) ? 'session_idle'
        : null
      if (debounced && s.statusEnteredAt) await this.evaluateDebouncedEdge(key, debounced, s, now, snapshot)
      else this.clearWakeTimer(key)

      // Last: when an append above throws, the next recompute tries it again.
      this.sessionCache.set(key, entry)
    }

    for (const [generation, until] of this.askedUntil) if (now >= until) this.askedUntil.delete(generation)
    for (const key of [...this.sessionCache.keys()]) {
      if (!liveSessionKeys.has(key)) { this.sessionCache.delete(key); this.clearWakeTimer(key) }
    }

    for (const { type, generation, subject, meta, tsMs } of openAndReviewGenerations(snapshot)) {
      if (type !== 'session_limit' || this.knownGenerations.has(generation) || this.liveEdgeGenerations.has(generation)) continue
      await this.appendEdge(subject.project, type, generation, subject, meta, tsMs)
      this.noteEdge(type, generation, false)
    }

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

  /** A time that is not valid or in the future appends now, or the timer would start again until
   * the clock gets there. */
  private async evaluateDebouncedEdge(
    key: string,
    type: 'session_blocked' | 'session_idle',
    s: LiveSession,
    now: number,
    snapshot: ProjectionInput,
  ): Promise<void> {
    const generation = sessionGenerationId(type, s.project, s.name, s.statusEnteredAt!)
    // Else each tick would start the timer again.
    if (this.liveEdgeGenerations.has(generation) || this.knownGenerations.has(generation)) {
      this.clearWakeTimer(key)
      return
    }
    if (type === 'session_blocked') this.holdForParent(s, generation, snapshot, now)
    const enteredMs = Date.parse(s.statusEnteredAt!)
    const elapsed = Number.isFinite(enteredMs) && enteredMs <= now ? now - enteredMs : EDGE_DEBOUNCE_MS
    if (elapsed >= EDGE_DEBOUNCE_MS) {
      this.clearWakeTimer(key)
      await this.appendSessionEdge(type, s, now)
      this.askParent(s, generation)
    } else {
      this.ensureWakeTimer(key, EDGE_DEBOUNCE_MS - elapsed)
    }
  }

  /** A pass that nobody waits for. An error that stays comes back with each signal: one line in the log. */
  async wake(): Promise<void> {
    try {
      await this.recompute()
    } catch (err) {
      this.logNew(err)
    }
  }

  private logNew(err: unknown): void {
    if (String(err) !== this.lastFailure) console.error('[attention] pass failed, tried again soon:', err)
    this.lastFailure = String(err)
  }

  private ensureWakeTimer(key: string, ms: number): void {
    if (this.wakeTimers.has(key)) return
    const timer = setTimeout(() => { this.wakeTimers.delete(key); void this.wake() }, Math.max(0, ms))
    timer.unref?.()
    this.wakeTimers.set(key, timer)
  }

  private clearWakeTimer(key: string): void {
    const t = this.wakeTimers.get(key)
    if (t) { clearTimeout(t); this.wakeTimers.delete(key) }
  }

  private async appendSessionEdge(
    type: 'session_idle' | 'session_blocked' | 'session_crashed',
    s: LiveSession,
    nowMs: number,
    firstSeen = false,
    finished?: true,
  ): Promise<void> {
    const generation = sessionGenerationId(type, s.project, s.name, s.statusEnteredAt!)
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
        : subject.kind === 'sessions' ? { payload: { sessions: subject.sessions, ...meta } }
        : { taskId: subject.taskId, payload: { taskId: subject.taskId, agents: subject.sessionNames, ...meta } }),
    })
  }

  private async project(snapshot: ProjectionInput): Promise<void> {
    const events = await collectEvents(await this.deps.listProjects(), snapshot, this.deps.readEvents)
    const projected = projectAttention({ ...snapshot, events, askedParent: this.askedParent() })

    const surfaced = new Set<string>()
    for (const item of projected.needsYou) {
      item.interrupt = this.liveEdgeGenerations.has(item.generation)
      surfaced.add(item.generation)
    }
    const waiting = this.markNews(snapshot, projected.ready, alertGenerations({ events, sessions: snapshot.sessions }))
    for (const [generation, type] of this.liveEdgeGenerations) {
      if (waiting.has(generation) || (!surfaced.has(generation) && ACT_TYPES.has(type))) continue
      this.liveEdgeGenerations.delete(generation)
      this.knownGenerations.add(generation)
    }

    this.deps.broadcast(projected)
  }

  private markNews(snapshot: ProjectionInput, ready: AttentionItem[], alerts: Set<string>): Set<string> {
    const waiting = new Set<string>()
    for (const row of ready) {
      row.interrupt = alerts.has(row.generation) && this.liveEdgeGenerations.has(row.generation)
    }
    const rows = new Map(ready.map((item) => [item.generation, item]))
    for (const s of snapshot.sessions) {
      if (s.status !== 'idle' || !s.statusEnteredAt || !s.userAt) continue
      if (ownerClass(s, snapshot.pins[s.project]?.has(s.name) ?? false) !== 'OWNED') continue
      const generation = sessionGenerationId('session_idle', s.project, s.name, s.statusEnteredAt)
      const isLive = this.liveEdgeGenerations.has(generation)
      if (!isLive && this.booted) continue
      const endedAt = workBelowEndedAt(s.name, snapshot.sessions, true)
      if (endedAt === null) continue
      const id = sessionKeyOf(s)
      const holdMs = endedAt + FINISHED_HOLD_MS - snapshot.nowMs
      if (holdMs > 0) {
        if (!isLive || alerts.has(generation) || this.finishedFor.get(id) === s.userAt) continue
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

  private async detectFinished(snapshot: ProjectionInput): Promise<void> {
    for (const s of snapshot.sessions) {
      if (s.status !== 'idle' || !idleNotifiable(s) || !s.statusEnteredAt || !s.userAt) continue
      const id = sessionKeyOf(s)
      if (this.finishedFor.get(id) === s.userAt) continue
      if (ownerClass(s, snapshot.pins[s.project]?.has(s.name) ?? false) !== 'OWNED') continue
      const endedAt = workBelowEndedAt(s.name, snapshot.sessions, true)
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
