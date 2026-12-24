/** Pure: no files, no clock, no push. Never import from `app/ui/src`. -> See:
 * doc/main/app/ui/notifications.md */

import type { YacoEvent } from './eventsLog'

export type AttentionTier = 'critical' | 'action' | 'handoff' | 'fyi'

export type AttentionType =
  | 'session_crashed'
  | 'session_blocked'
  | 'task_blocked'
  | 'session_idle'
  | 'task_done'

export type OwnerClass = 'OWNED' | 'DELEGATED'

export type AttentionGroup = 'needs-you' | 'ready' | 'recent'

export type AttentionSubject =
  | { kind: 'session'; project: string; sessionName: string }
  | { kind: 'task'; project: string; taskId: string; sessionNames: string[] }

/** Nothing stores "open" or "read": each projection finds them again. */
export interface AttentionItem {
  /** `<type>:<proj>::<key>:<enteredAt>` */
  generation: string
  type: AttentionType
  tier: AttentionTier
  group: AttentionGroup
  subject: AttentionSubject
  title: string
  message: string
  tsMs: number
  /** Always 1: each condition has its own row. */
  count: number
  /** Always false here; the engine sets it. */
  interrupt: boolean
}

export type BadgeColor = 'red' | 'orange' | 'yellow' | null

export interface AttentionBadge {
  count: number
  color: BadgeColor
}

export interface AttentionSnapshot {
  needsYou: AttentionItem[]
  ready: AttentionItem[]
  recent: AttentionItem[]
  badgesByProject: Record<string, AttentionBadge>
  badgesBySession: Record<string, AttentionBadge>
  global: AttentionBadge
  /** Open blocks that are not shown now and can come back: a question that another block of its
   * session hides, and a block that the parent agent owns. */
  hidden: string[]
}

export interface LiveSession {
  project: string
  name: string
  /** Stays when the session gets another name. */
  sessionId?: string
  status: 'starting' | 'idle' | 'processing' | 'blocked' | 'crashed'
  statusEnteredAt?: string
  exitCode?: number
  blockReason?: string
  idleReason?: 'interrupted'
  spawnedBy?: 'user:web' | 'user:terminal' | 'agent'
  parentSession?: string
  /** ISO time of the last message of the user. Absent: none since the state file has it. */
  userAt?: string
  /** Set when the session is `blocked` only for the user: it asked, and goes on with the work
   * that it began then. */
  workingSince?: string
  /** When it asked the question that this block hides. */
  askedAt?: string
  notice?: string
}

export interface LiveTask {
  project: string
  id: string
  state: 'ready' | 'running' | 'done' | 'blocked' | 'cancelled'
  stateEnteredAt?: string
  agents: string[]
  notice?: string
}

/** Key -> server time (ms). */
export interface Watermarks {
  projectReadAt: Record<string, number>
  sessionReadAt: Record<string, number>
  recentClearedAt?: Record<string, number>
}

export interface ProjectionInput {
  events: YacoEvent[]
  sessions: LiveSession[]
  tasks: LiveTask[]
  /** Project -> names of its pinned sessions. */
  pins: Record<string, Set<string>>
  watermarks: Watermarks
  nowMs: number
  /** A new entry into the status has a new generation, so it shows again. */
  dismissedActGen?: Set<string>
}

const SESSION_KINDS = new Set(['session_idle', 'session_blocked', 'session_crashed'])
const TASK_KINDS = new Set(['task_done', 'task_blocked'])

export const ACT_TYPES: ReadonlySet<AttentionType> = new Set<AttentionType>(['session_crashed', 'session_blocked', 'task_blocked'])

export function sessionGenerationId(
  type: 'session_idle' | 'session_blocked' | 'session_crashed',
  project: string,
  sessionName: string,
  statusEnteredAt: string,
): string {
  return `${type}:${project}::${sessionName}:${statusEnteredAt}`
}

/** As the generations that they had and will have. */
export const hiddenQuestions = (sessions: LiveSession[]): string[] =>
  sessions.flatMap((s) => (s.askedAt ? [sessionGenerationId('session_blocked', s.project, s.name, s.askedAt)] : []))

export function taskGenerationId(
  type: 'task_done' | 'task_blocked',
  project: string,
  taskId: string,
  stateEnteredAt: string,
): string {
  return `${type}:${project}::${taskId}:${stateEnteredAt}`
}

const TIER_BY_TYPE: Record<AttentionType, AttentionTier> = {
  session_crashed: 'critical',
  session_blocked: 'action',
  task_blocked: 'action',
  session_idle: 'handoff', // 'fyi' for a delegated owner
  task_done: 'handoff',
}

/** An unknown origin counts as OWNED: better a notice too many. */
export function ownerClass(session: { spawnedBy?: string }, pinned: boolean): OwnerClass {
  if (session.spawnedBy?.startsWith('user:')) return 'OWNED'
  if (pinned) return 'OWNED'
  if (session.spawnedBy === 'agent') return 'DELEGATED'
  return 'OWNED'
}

function isPinned(pins: Record<string, Set<string>>, project: string, name: string): boolean {
  return pins[project]?.has(name) ?? false
}

export function idleNotifiable(session: { idleReason?: string } | null | undefined): boolean {
  return session?.idleReason !== 'interrupted'
}

function interruptedIdleGeneration(session: LiveSession): string | null {
  if (session.status !== 'idle' || session.idleReason !== 'interrupted' || !session.statusEnteredAt) return null
  return sessionGenerationId('session_idle', session.project, session.name, session.statusEnteredAt)
}

/** Each pass goes through all events, and the event log gives the same objects each time. */
const tsMsByEvent = new WeakMap<YacoEvent, number>()

function tsMsOf(event: YacoEvent): number {
  let ms = tsMsByEvent.get(event)
  if (ms === undefined) {
    ms = Date.parse(event.ts) || 0
    tsMsByEvent.set(event, ms)
  }
  return ms
}

function badgeColorForTier(tier: AttentionTier): Exclude<BadgeColor, null> {
  if (tier === 'critical') return 'red'
  if (tier === 'action') return 'orange'
  return 'yellow'
}

const TIER_RANK: Record<Exclude<BadgeColor, null>, number> = { red: 3, orange: 2, yellow: 1 }

function worseColor(a: BadgeColor, b: BadgeColor): BadgeColor {
  if (!a) return b
  if (!b) return a
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b
}

/** `finished`: the session was idle before, and its last agent ended then. */
export interface EdgeMeta { exitCode?: number; blockReason?: string; agents?: string[]; owner?: OwnerClass; notice?: string; userAt?: string; finished?: true }

interface EventMeta extends EdgeMeta { sessionName?: string; taskId?: string }

function metaOf(event: YacoEvent): EventMeta {
  const p = (event.payload ?? {}) as Record<string, unknown>
  return {
    sessionName: typeof p.sessionName === 'string' ? p.sessionName : event.sessionId,
    taskId: typeof p.taskId === 'string' ? p.taskId : event.taskId,
    agents: Array.isArray(p.agents) ? (p.agents.filter((a) => typeof a === 'string') as string[]) : undefined,
    exitCode: typeof p.exitCode === 'number' ? p.exitCode : undefined,
    blockReason: typeof p.blockReason === 'string' ? p.blockReason : undefined,
    owner: p.owner === 'OWNED' || p.owner === 'DELEGATED' ? p.owner : undefined,
    notice: typeof p.notice === 'string' && p.notice ? p.notice : undefined,
    userAt: typeof p.userAt === 'string' ? p.userAt : undefined,
    finished: p.finished === true ? true : undefined,
  }
}

function noticeText(notice: string | undefined): string {
  return notice?.trim() ?? ''
}

function sessionTitle(type: AttentionType, exitCode?: number, blockReason?: string): string {
  if (type === 'session_crashed') return exitCode !== undefined ? `Crashed (exit ${exitCode})` : 'Crashed'
  if (type === 'session_blocked') {
    if (blockReason === 'permission') return 'Needs approval'
    if (blockReason === 'question') return 'Has a question'
    if (blockReason === 'trust') return 'Needs trust review'
    return 'Needs you'
  }
  return 'Your turn'
}

/** An ACT row comes to Recent only when it is over or dismissed, so its text is in the past
 * tense. */
function sessionPastTitle(type: AttentionType, exitCode?: number, blockReason?: string): string {
  if (type === 'session_crashed') return exitCode !== undefined ? `Crashed (exit ${exitCode})` : 'Crashed'
  return blockReason === 'question' ? 'Had a question' : 'Was blocked'
}

interface LiveIndex {
  sessionByKey: Map<string, LiveSession>
  taskByKey: Map<string, LiveTask>
}

function liveKey(project: string, name: string): string {
  return `${project}::${name}`
}

function buildLiveIndex(input: ProjectionInput): LiveIndex {
  const sessionByKey = new Map<string, LiveSession>()
  for (const s of input.sessions) sessionByKey.set(liveKey(s.project, s.name), s)
  const taskByKey = new Map<string, LiveTask>()
  for (const t of input.tasks) taskByKey.set(liveKey(t.project, t.id), t)
  return { sessionByKey, taskByKey }
}

type ActDisposition = 'NEEDS_YOU' | 'SUPPRESSED' | 'ACKED'

type OwnerVerdict = 'SURFACE' | 'SUPPRESS'

interface ClassifiedAct {
  item: AttentionItem
  disposition: ActDisposition
}

/** So long, a delegated block belongs to the parent agent. Then the user gets it: the parent can
 * hang. */
const GRACE_MS = 10 * 60 * 1000

function buildOpenAct(input: ProjectionInput): AttentionItem[] {
  const items: AttentionItem[] = []

  for (const s of input.sessions) {
    if (s.status !== 'blocked' && s.status !== 'crashed') continue
    const enteredAt = s.statusEnteredAt
    if (!enteredAt) continue // no stable generation without it
    const type: AttentionType = s.status === 'crashed' ? 'session_crashed' : 'session_blocked'
    items.push({
      generation: sessionGenerationId(type, s.project, s.name, enteredAt),
      type,
      tier: TIER_BY_TYPE[type],
      group: 'needs-you',
      subject: { kind: 'session', project: s.project, sessionName: s.name },
      title: sessionTitle(type, s.exitCode, s.blockReason),
      // The title has the exit code of a crash already.
      message: type === 'session_crashed' ? '' : noticeText(s.notice),
      tsMs: Date.parse(enteredAt) || 0,
      count: 1,
      interrupt: false,
    })
  }

  for (const t of input.tasks) {
    if (t.state !== 'blocked') continue
    const enteredAt = t.stateEnteredAt
    if (!enteredAt) continue
    items.push({
      generation: taskGenerationId('task_blocked', t.project, t.id, enteredAt),
      type: 'task_blocked',
      tier: 'action',
      group: 'needs-you',
      subject: { kind: 'task', project: t.project, taskId: t.id, sessionNames: t.agents },
      title: `Task blocked: ${t.id}`,
      message: noticeText(t.notice),
      tsMs: Date.parse(enteredAt) || 0,
      count: 1,
      interrupt: false,
    })
  }

  return items
}

/** Only a fresh delegated block stays hidden, while its parent works. Each doubt (no parent,
 * another project, a bad time) goes to the user. */
function ownerDisposition(
  item: AttentionItem,
  input: ProjectionInput,
  live: LiveIndex,
): OwnerVerdict {
  if (item.type === 'session_crashed') return 'SURFACE'
  if (item.type === 'task_blocked') return 'SURFACE'
  if (item.subject.kind !== 'session') return 'SURFACE'
  const proj = item.subject.project
  const name = item.subject.sessionName
  const session = live.sessionByKey.get(liveKey(proj, name))
  if (!session) return 'SURFACE'

  const pinned = isPinned(input.pins, proj, name)
  if (ownerClass(session, pinned) === 'OWNED') return 'SURFACE'

  const parentName = session.parentSession
  if (!parentName) return 'SURFACE'
  const parent = live.sessionByKey.get(liveKey(proj, parentName))
  if (!parent) return 'SURFACE'

  // Not item.tsMs, which is 0 for a bad time.
  const enteredMs = Date.parse(session.statusEnteredAt ?? '')
  const fresh =
    Number.isFinite(enteredMs) && enteredMs <= input.nowMs && input.nowMs - enteredMs < GRACE_MS
  const works = parent.status === 'processing' || parent.workingSince !== undefined
  if (works && fresh) return 'SUPPRESS'
  return 'SURFACE'
}

function classifyAct(
  input: ProjectionInput,
  live: LiveIndex,
): ClassifiedAct[] {
  return buildOpenAct(input).map((item) => {
    const acked = input.dismissedActGen?.has(item.generation) ?? false
    const verdict = ownerDisposition(item, input, live)
    const disposition: ActDisposition = acked
      ? 'ACKED'
      : verdict === 'SUPPRESS'
        ? 'SUPPRESSED'
        : 'NEEDS_YOU' // also after the grace time
    return { item, disposition }
  })
}

/** An unread row goes to Recent after this time. */
const READY_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

const asks = (notice: string | undefined): boolean => /[?？]/.test(notice?.trimEnd().slice(-200) ?? '')

/** Oldest first, by `liveKey`. */
function idleEdges(events: readonly YacoEvent[]): Map<string, YacoEvent[]> {
  const byKey = new Map<string, YacoEvent[]>()
  for (const ev of events) {
    if (ev.kind !== 'session_idle') continue
    const { sessionName } = metaOf(ev)
    if (!sessionName) continue
    const key = liveKey(ev.projectId, sessionName)
    const edges = byKey.get(key)
    if (edges) edges.push(ev)
    else byKey.set(key, [ev])
  }
  for (const edges of byKey.values()) edges.sort((a, b) => tsMsOf(a) - tsMsOf(b))
  return byKey
}

/** The first one after each message of the user, which is the answer, one that ends with a
 * question, and the end of the last agent. */
function newsOf(edges: YacoEvent[]): YacoEvent[] {
  const answered = new Set<string>()
  return edges.filter((ev) => {
    const { userAt, notice, finished } = metaOf(ev)
    const isAnswer = userAt !== undefined && !answered.has(userAt)
    if (userAt !== undefined) answered.add(userAt)
    return isAnswer || finished || asks(notice)
  })
}

export const newsGenerations = (events: YacoEvent[]): Set<string> =>
  new Set([...idleEdges(events).values()].flatMap(newsOf).map((ev) => ev.id))

/** What a session keeps under a new name: its first and its last news since `userAt`. */
export function newsToKeep(events: readonly YacoEvent[], { project, name, userAt }: Pick<LiveSession, 'project' | 'name' | 'userAt'>): YacoEvent[] {
  const news = newsOf(idleEdges(events).get(liveKey(project, name)) ?? []).filter((ev) => userAt !== undefined && metaOf(ev).userAt === userAt)
  return news.filter((_, i) => i === 0 || i === news.length - 1)
}

/** 0 when there is none, `null` while one works or waits for an answer. A handle is unique over
 * all projects. */
export function workBelowEndedAt(name: string, sessions: LiveSession[]): number | null {
  let endedAt = 0
  const below = new Set([name])
  // The set grows while it is read, so this goes down the whole tree.
  for (const parent of below) {
    for (const s of sessions) {
      if (s.parentSession !== parent || below.has(s.name)) continue
      if (s.status !== 'idle' && s.status !== 'crashed') return null
      below.add(s.name)
      endedAt = Math.max(endedAt, Date.parse(s.statusEnteredAt ?? '') || 0)
    }
  }
  return endedAt
}

/** Its last text when the session is idle with no work below it, else the last news since the
 * message of the user. */
function buildReview(input: ProjectionInput): AttentionItem[] {
  const { projectReadAt, sessionReadAt } = input.watermarks
  const edgesByKey = idleEdges(input.events)
  const ready: AttentionItem[] = []
  for (const s of input.sessions) {
    if (s.status === 'blocked' || s.status === 'crashed') continue // It has a row in "Needs you".
    if (ownerClass(s, isPinned(input.pins, s.project, s.name)) !== 'OWNED') continue
    const key = liveKey(s.project, s.name)
    const edges = edgesByKey.get(key) ?? []
    const current = s.status === 'idle' && idleNotifiable(s) && s.statusEnteredAt
      ? edges.find((ev) => ev.id === sessionGenerationId('session_idle', s.project, s.name, s.statusEnteredAt!))
      : undefined
    const isOver = current !== undefined && workBelowEndedAt(s.name, input.sessions) !== null
    const finished = current && edges.findLast((edge) => metaOf(edge).finished && tsMsOf(edge) > tsMsOf(current))
    const ev = isOver ? finished ?? current : newsOf(edges).findLast((news) =>
      news === current || (s.userAt !== undefined && news.ts >= s.userAt && news.id !== interruptedIdleGeneration(s)))
    if (!ev) continue
    const tsMs = tsMsOf(ev)
    if (tsMs <= Math.max(projectReadAt[s.project] ?? 0, sessionReadAt[key] ?? 0)) continue
    if (input.nowMs - tsMs > READY_MAX_AGE_MS) continue
    ready.push({
      generation: ev.id,
      type: 'session_idle',
      tier: 'handoff',
      group: 'ready',
      subject: { kind: 'session', project: s.project, sessionName: s.name },
      title: ev === finished ? 'Agents finished' : ev === current ? 'Your turn' : 'Replied',
      message: noticeText(metaOf(ev).notice),
      tsMs,
      count: 1,
      interrupt: false,
    })
  }
  return ready
}

/** By project, the oldest wait first: of the projects, and in each. */
function byWait(items: AttentionItem[]): AttentionItem[] {
  const oldest = new Map<string, number>()
  for (const { subject: { project }, tsMs } of items) oldest.set(project, Math.min(oldest.get(project) ?? Infinity, tsMs))
  return [...items].sort((a, b) => {
    const [p, q] = [a.subject.project, b.subject.project]
    return oldest.get(p)! - oldest.get(q)! || p.localeCompare(q) || a.tsMs - b.tsMs
  })
}

/** Each ACT row here is over or dismissed: `liveOutOfRecent` keeps the others out. So it is
 * always 'fyi' and in the past tense. */
function buildHistory(
  input: ProjectionInput,
  live: LiveIndex,
  liveOutOfRecent: Set<string>,
  readyGenerations: Set<string>,
): AttentionItem[] {
  const recentClearedAt = input.watermarks.recentClearedAt ?? {}
  const out: AttentionItem[] = []

  for (const ev of input.events) {
    if (!SESSION_KINDS.has(ev.kind) && !TASK_KINDS.has(ev.kind)) continue
    const m = metaOf(ev)
    const tsMs = tsMsOf(ev)

    const generation = ev.id
    let subject: AttentionSubject
    const type = ev.kind as AttentionType
    if (SESSION_KINDS.has(ev.kind)) {
      if (!m.sessionName) continue
      subject = { kind: 'session', project: ev.projectId, sessionName: m.sessionName }
    } else {
      if (!m.taskId) continue
      subject = { kind: 'task', project: ev.projectId, taskId: m.taskId, sessionNames: m.agents ?? [] }
    }
    if (type === 'session_idle' && subject.kind === 'session') {
      const liveSession = live.sessionByKey.get(liveKey(ev.projectId, subject.sessionName))
      if (liveSession && interruptedIdleGeneration(liveSession) === generation) continue
    }

    if (liveOutOfRecent.has(generation) || readyGenerations.has(generation)) continue

    const cleared = recentClearedAt[ev.projectId]
    if (cleared !== undefined && tsMs <= cleared) continue

    const isAct = ACT_TYPES.has(type)
    const tier: AttentionTier = isAct
      ? 'fyi'
      : type === 'session_idle' && m.owner === 'DELEGATED'
        ? 'fyi'
        : TIER_BY_TYPE[type]
    const title =
      subject.kind === 'session'
        ? isAct
          ? sessionPastTitle(type, m.exitCode, m.blockReason)
          : sessionTitle(type, m.exitCode, m.blockReason)
        : isAct
          ? `Was blocked: ${subject.taskId}`
          : `Task done: ${subject.taskId}`
    out.push({
      generation,
      type,
      tier,
      group: 'recent',
      subject,
      title,
      message: type === 'session_crashed' ? '' : noticeText(m.notice),
      tsMs,
      count: 1,
      interrupt: false,
    })
  }

  out.sort((a, b) => b.tsMs - a.tsMs)
  return out
}

function buildParentMap(sessions: LiveSession[]): Map<string, Map<string, string>> {
  const byProject = new Map<string, Map<string, string>>()
  for (const s of sessions) {
    if (!s.parentSession) continue
    const m = byProject.get(s.project) ?? new Map<string, string>()
    m.set(s.name, s.parentSession)
    byProject.set(s.project, m)
  }
  return byProject
}

/** A set: two agents of one task can have the same ancestor, which counts once. */
function sessionRollupNames(
  names: string[],
  parents: Map<string, string> | undefined,
): Set<string> {
  const keys = new Set<string>()
  for (const name of names) {
    let cur: string | undefined = name
    while (cur && !keys.has(cur)) {
      keys.add(cur)
      cur = parents?.get(cur)
    }
  }
  return keys
}

function buildBadges(
  needsYou: AttentionItem[],
  ready: AttentionItem[],
  parentByProject: Map<string, Map<string, string>>,
): Pick<AttentionSnapshot, 'badgesByProject' | 'badgesBySession' | 'global'> {
  const byProject = new Map<string, AttentionBadge>()
  const bySession = new Map<string, AttentionBadge>()
  const global: AttentionBadge = { count: 0, color: null }
  const add = (badge: AttentionBadge, color: BadgeColor): AttentionBadge => {
    badge.count += 1
    badge.color = worseColor(badge.color, color)
    return badge
  }

  const account = (item: AttentionItem) => {
    const color = badgeColorForTier(item.tier)
    const proj = item.subject.project
    byProject.set(proj, add(byProject.get(proj) ?? { count: 0, color: null }, color))

    const names =
      item.subject.kind === 'session' ? [item.subject.sessionName] : item.subject.sessionNames
    for (const name of sessionRollupNames(names, parentByProject.get(proj))) {
      const key = liveKey(proj, name)
      bySession.set(key, add(bySession.get(key) ?? { count: 0, color: null }, color))
    }

    add(global, color)
  }

  for (const it of needsYou) account(it)
  for (const it of ready) account(it)

  return { badgesByProject: Object.fromEntries(byProject), badgesBySession: Object.fromEntries(bySession), global }
}

export function projectAttention(input: ProjectionInput): AttentionSnapshot {
  const live = buildLiveIndex(input)
  const classified = classifyAct(input, live)
  const needsYou = byWait(classified.filter((c) => c.disposition === 'NEEDS_YOU').map((c) => c.item))
  // A dismissed one is not held out, so that it shows once in Recent.
  const liveOutOfRecent = new Set(
    classified.filter((c) => c.disposition !== 'ACKED').map((c) => c.item.generation),
  )

  const ready = byWait(buildReview(input))
  const readyGenerations = new Set(ready.map((i) => i.generation))

  const recent = buildHistory(input, live, liveOutOfRecent, readyGenerations)

  const suppressed = classified.filter((c) => c.disposition === 'SUPPRESSED').map((c) => c.item.generation)

  const badges = buildBadges(needsYou, ready, buildParentMap(input.sessions))

  return { needsYou, ready, recent, ...badges, hidden: [...hiddenQuestions(input.sessions), ...suppressed] }
}

/** Each of them must have an event after the boot. */
export function openAndReviewGenerations(input: ProjectionInput): {
  type: AttentionType
  generation: string
  subject: AttentionSubject
  meta: EdgeMeta
  tsMs: number
}[] {
  const live = buildLiveIndex(input)
  const out: ReturnType<typeof openAndReviewGenerations> = []

  for (const it of buildOpenAct(input)) {
    let meta: EdgeMeta
    if (it.subject.kind === 'session') {
      // With the project: two projects can have a session of the same name.
      const s = live.sessionByKey.get(liveKey(it.subject.project, it.subject.sessionName))
      meta = { exitCode: s?.exitCode, blockReason: s?.blockReason, notice: s?.notice }
    } else {
      const t = live.taskByKey.get(liveKey(it.subject.project, it.subject.taskId))
      meta = { agents: it.subject.sessionNames, notice: t?.notice }
    }
    out.push({ type: it.type, generation: it.generation, subject: it.subject, meta, tsMs: it.tsMs })
  }

  // An idle session with no notice has no finished turn: it was only started or restored.
  for (const s of input.sessions) {
    if (s.status !== 'idle' || !s.statusEnteredAt || !s.notice) continue
    if (!idleNotifiable(s)) continue
    const pinned = isPinned(input.pins, s.project, s.name)
    const owner = ownerClass(s, pinned)
    const type: AttentionType = 'session_idle'
    out.push({
      type,
      generation: sessionGenerationId(type, s.project, s.name, s.statusEnteredAt),
      subject: { kind: 'session', project: s.project, sessionName: s.name },
      meta: { owner, notice: s.notice, userAt: s.userAt },
      tsMs: Date.parse(s.statusEnteredAt) || 0,
    })
  }
  for (const t of input.tasks) {
    if (t.state !== 'done' || !t.stateEnteredAt) continue
    out.push({
      type: 'task_done',
      generation: taskGenerationId('task_done', t.project, t.id, t.stateEnteredAt),
      subject: { kind: 'task', project: t.project, taskId: t.id, sessionNames: t.agents },
      meta: { agents: t.agents, notice: t.notice },
      tsMs: Date.parse(t.stateEnteredAt) || 0,
    })
  }

  return out
}
