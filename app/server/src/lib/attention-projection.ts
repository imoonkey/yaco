/** Pure: no files, no clock, no push. Never import from `app/ui/src`. -> See:
 * doc/main/app/ui/notifications.md */

import { clampText, withoutMarkdown } from './plain-text'
import { answerStart, type Ask, type AskOption } from 'yaco-cli/core/agent'
import type { YacoEvent } from './eventsLog'

export type AttentionTier = 'critical' | 'action' | 'handoff' | 'fyi'

export type AttentionType =
  | 'session_crashed'
  | 'session_blocked'
  | 'session_ask'
  | 'task_blocked'
  | 'session_idle'
  | 'session_limit'
  | 'task_done'

export type OwnerClass = 'OWNED' | 'DELEGATED'

export type AttentionGroup = 'needs-you' | 'ready' | 'recent'

export type AttentionSubject =
  /** `task`: only while the name says nothing, because yaco made it. */
  | { kind: 'session'; project: string; sessionName: string; task?: string }
  | { kind: 'task'; project: string; taskId: string; sessionNames: string[] }
  /** All that one usage limit stopped, in any project. `project` is that of the first one. */
  | { kind: 'sessions'; project: string; sessions: { project: string; name: string }[] }

export interface AttentionItem {
  generation: string
  type: AttentionType
  tier: AttentionTier
  group: AttentionGroup
  subject: AttentionSubject
  title: string
  message: string
  /** The start of an answer in Ready, without Markdown, for an alert. */
  answer?: string
  tsMs: number
  count: number
  interrupt: boolean
  ask?: { options: AskOption[]; otherwise: string; reply: string }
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
  hidden: string[]
  /** `project::name` of the sessions whose permission request their parent has now. */
  withParent: string[]
}

export interface LiveSession {
  project: string
  name: string
  task?: string
  createdAt?: string
  sessionId?: string
  status: 'starting' | 'idle' | 'processing' | 'blocked' | 'crashed'
  statusEnteredAt?: string
  exitCode?: number
  blockReason?: string
  idleReason?: 'interrupted' | 'limit'
  spawnedBy?: 'user:web' | 'user:terminal' | 'agent' | 'schedule'
  parentSession?: string
  userAt?: string
  workingSince?: string
  askedAt?: string
  notice?: string
  asks?: Ask[]
}

export interface LiveTask {
  project: string
  id: string
  state: 'ready' | 'running' | 'done' | 'blocked' | 'cancelled'
  stateEnteredAt?: string
  agents: string[]
  notice?: string
}

export interface Watermarks {
  projectReadAt: Record<string, number>
  sessionReadAt: Record<string, number>
  recentClearedAt?: Record<string, number>
}

export interface ProjectionInput {
  events: YacoEvent[]
  sessions: LiveSession[]
  tasks: LiveTask[]
  pins: Record<string, Set<string>>
  watermarks: Watermarks
  nowMs: number
  dismissedActGen?: Set<string>
  /** The permission requests that a parent has now. */
  askedParent?: ReadonlySet<string>
}

const SESSION_KINDS = new Set(['session_idle', 'session_blocked', 'session_crashed'])
const TASK_KINDS = new Set(['task_done', 'task_blocked'])

export const ACT_TYPES: ReadonlySet<AttentionType> = new Set<AttentionType>(['session_crashed', 'session_blocked', 'session_limit', 'task_blocked'])

export function sessionGenerationId(
  type: 'session_idle' | 'session_blocked' | 'session_crashed',
  project: string,
  sessionName: string,
  statusEnteredAt: string,
): string {
  return `${type}:${project}::${sessionName}:${statusEnteredAt}`
}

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
  session_ask: 'action',
  session_limit: 'action',
  task_blocked: 'action',
  session_idle: 'handoff',
  task_done: 'handoff',
}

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
  return session?.idleReason === undefined
}

function silentIdleGeneration(session: LiveSession): string | null {
  if (session.status !== 'idle' || idleNotifiable(session) || !session.statusEnteredAt) return null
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

/** In any project: a session name is unique on the machine. */
export const parentOf = (s: LiveSession, sessions: readonly LiveSession[]): LiveSession | undefined =>
  s.parentSession === undefined ? undefined : sessions.find(({ name }) => name === s.parentSession)

export const canDecide = (parent: LiveSession | undefined): boolean =>
  parent?.status === 'processing' || (parent?.status === 'idle' && parent.idleReason !== 'limit')

const GRACE_MS = 10 * 60 * 1000
const ANSWER_MAX_CHARS = 200

function buildOpenAct(input: ProjectionInput): AttentionItem[] {
  const items: AttentionItem[] = []

  for (const s of input.sessions) {
    if (s.status !== 'blocked' && s.status !== 'crashed') continue
    const enteredAt = s.statusEnteredAt
    if (!enteredAt) continue
    const type: AttentionType = s.status === 'crashed' ? 'session_crashed' : 'session_blocked'
    items.push({
      generation: sessionGenerationId(type, s.project, s.name, enteredAt),
      type,
      tier: TIER_BY_TYPE[type],
      group: 'needs-you',
      subject: { kind: 'session', project: s.project, sessionName: s.name },
      title: sessionTitle(type, s.exitCode, s.blockReason),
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

  return [...items, ...limitItems(input.sessions)]
}

const askGeneration = (s: LiveSession, { id, at }: Ask): string => `session_ask:${s.project}::${s.name}:${id}:${at}`

/** The question behind a row, also to answer it. */
export function findAsk(sessions: LiveSession[], generation: string): { session: LiveSession; ask: Ask } | undefined {
  for (const session of sessions) {
    const ask = session.asks?.find((held) => askGeneration(session, held) === generation)
    if (ask) return { session, ask }
  }
  return undefined
}

/** Not in `buildOpenAct`: a question makes no event, no alert and no history. */
const askItems = (sessions: LiveSession[]): AttentionItem[] =>
  sessions.filter(({ status }) => status !== 'crashed').flatMap((s) => (s.asks ?? []).map((ask) => ({
    generation: askGeneration(s, ask),
    type: 'session_ask' as const,
    tier: TIER_BY_TYPE.session_ask,
    group: 'needs-you' as const,
    subject: { kind: 'session' as const, project: s.project, sessionName: s.name },
    title: 'Asks you',
    message: ask.question,
    tsMs: Date.parse(ask.at),
    count: 1,
    interrupt: false,
    ask: { options: ask.options, otherwise: ask.otherwise, reply: answerStart(ask) },
  })))

const sinceMs = (s: LiveSession): number => Date.parse(s.statusEnteredAt ?? '') || 0

const HAS_DATE = /[A-Z][a-z]{2} \d/
const CLOCK = /\b(\d{1,2})(?::(\d\d))?(am|pm)\b/

/** The day of the reset, the same for all that one limit stops: "resets 6pm" is the next 6 pm. */
function resetDay(text: string, stoppedMs: number): string {
  const day = new Date(stoppedMs)
  const [, hour, minute, half] = CLOCK.exec(text) ?? []
  if (hour) {
    day.setHours((Number(hour) % 12) + (half === 'pm' ? 12 : 0), Number(minute ?? 0), 0, 0)
    if (day.getTime() <= stoppedMs) day.setDate(day.getDate() + 1)
  }
  return day.toDateString()
}

function limitGeneration(s: LiveSession): string {
  const text = noticeText(s.notice)
  return ['session_limit', ...(HAS_DATE.test(text) ? [] : [resetDay(text, sinceMs(s))]), text].join(':')
}

/** One item for each limit: its text names the limit and the reset. */
function limitItems(sessions: LiveSession[]): AttentionItem[] {
  const stopped = sessions.filter((s) => s.status === 'idle' && s.idleReason === 'limit').sort((a, b) => sinceMs(a) - sinceMs(b))
  const byLimit = new Map<string, LiveSession[]>()
  for (const s of stopped) {
    const generation = limitGeneration(s)
    byLimit.set(generation, [...(byLimit.get(generation) ?? []), s])
  }
  return [...byLimit].map(([generation, group]) => ({
    generation,
    type: 'session_limit',
    tier: TIER_BY_TYPE.session_limit,
    group: 'needs-you',
    subject: { kind: 'sessions', project: group[0]!.project, sessions: group.map(({ project, name }) => ({ project, name })) },
    title: 'Usage limit',
    message: noticeText(group[0]!.notice),
    tsMs: sinceMs(group[0]!),
    count: 1,
    interrupt: false,
  }))
}

/** A permission request stays hidden while its parent has it, and another fresh delegated block
 * while its parent works. Each doubt (no parent,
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

  if (session.blockReason === 'permission') {
    const isAsked = input.askedParent?.has(item.generation) && canDecide(parentOf(session, input.sessions))
    return isAsked ? 'SUPPRESS' : 'SURFACE'
  }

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
        : 'NEEDS_YOU'
    return { item, disposition }
  })
}

const READY_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

const asks = (notice: string | undefined): boolean => /[?？]/.test(notice?.trimEnd().slice(-200) ?? '')

/** Only of these sessions: the log holds thousands of edges of sessions that are gone. */
function idleEdges(events: readonly YacoEvent[], sessions: readonly Pick<LiveSession, 'project' | 'name'>[]): Map<string, YacoEvent[]> {
  const byKey = new Map<string, YacoEvent[]>(sessions.map((s) => [liveKey(s.project, s.name), []]))
  for (const ev of events) {
    if (ev.kind !== 'session_idle') continue
    const { sessionName } = metaOf(ev)
    if (sessionName) byKey.get(liveKey(ev.projectId, sessionName))?.push(ev)
  }
  for (const edges of byKey.values()) edges.sort((a, b) => tsMsOf(a) - tsMsOf(b))
  return byKey
}

function newsOf(edges: YacoEvent[]): YacoEvent[] {
  const answered = new Set<string>()
  return edges.filter((ev) => {
    const { userAt, notice, finished } = metaOf(ev)
    const isAnswer = userAt !== undefined && !answered.has(userAt)
    if (userAt !== undefined) answered.add(userAt)
    return isAnswer || finished || asks(notice)
  })
}

/** The news that interrupt: only the first question in the text after a message of the user. */
function alertsOf(edges: YacoEvent[]): YacoEvent[] {
  const asked = new Set<string>()
  return newsOf(edges).filter((ev) => {
    const { userAt, notice, finished } = metaOf(ev)
    if (userAt === undefined || !asks(notice)) return true
    const isRepeat = asked.has(userAt)
    asked.add(userAt)
    return finished || !isRepeat
  })
}

export const alertGenerations = ({ events, sessions }: Pick<ProjectionInput, 'events' | 'sessions'>): Set<string> =>
  new Set([...idleEdges(events, sessions).values()].flatMap(alertsOf).map((ev) => ev.id))

export function newsToKeep(events: readonly YacoEvent[], { project, name, userAt }: Pick<LiveSession, 'project' | 'name' | 'userAt'>): YacoEvent[] {
  const news = newsOf(idleEdges(events, [{ project, name }]).get(liveKey(project, name))!).filter((ev) => userAt !== undefined && metaOf(ev).userAt === userAt)
  return news.filter((_, i) => i === 0 || i === news.length - 1)
}

/** `stoppedWorks`: one that the usage limit stopped goes on later, so the work is not finished. */
export function workBelowEndedAt(name: string, sessions: LiveSession[], stoppedWorks = false): number | null {
  let endedAt = 0
  const below = new Set([name])
  // The set grows while it is read, so this goes down the whole tree.
  for (const parent of below) {
    for (const s of sessions) {
      if (s.parentSession !== parent || below.has(s.name)) continue
      if ((s.status !== 'idle' && s.status !== 'crashed') || (stoppedWorks && s.idleReason === 'limit')) return null
      below.add(s.name)
      endedAt = Math.max(endedAt, Date.parse(s.statusEnteredAt ?? '') || 0)
    }
  }
  return endedAt
}

function buildReview(input: ProjectionInput): AttentionItem[] {
  const { projectReadAt, sessionReadAt } = input.watermarks
  const edgesByKey = idleEdges(input.events, input.sessions)
  const ready: AttentionItem[] = []
  for (const s of input.sessions) {
    if (s.status === 'blocked' || s.status === 'crashed') continue
    if (ownerClass(s, isPinned(input.pins, s.project, s.name)) !== 'OWNED') continue
    const key = liveKey(s.project, s.name)
    const edges = edgesByKey.get(key) ?? []
    const current = s.status === 'idle' && idleNotifiable(s) && s.statusEnteredAt
      ? edges.find((ev) => ev.id === sessionGenerationId('session_idle', s.project, s.name, s.statusEnteredAt!))
      : undefined
    const isOver = current !== undefined && workBelowEndedAt(s.name, input.sessions) !== null
    const finished = current && edges.findLast((edge) => metaOf(edge).finished && tsMsOf(edge) > tsMsOf(current))
    const ev = isOver ? finished ?? current : newsOf(edges).findLast((news) =>
      news === current || (s.userAt !== undefined && news.ts >= s.userAt && news.id !== silentIdleGeneration(s)))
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
      answer: clampText(withoutMarkdown(noticeText(metaOf(ev).notice)), ANSWER_MAX_CHARS),
      tsMs,
      count: 1,
      interrupt: false,
    })
  }
  return ready
}

function byWait(items: AttentionItem[]): AttentionItem[] {
  const oldest = new Map<string, number>()
  for (const { subject: { project }, tsMs } of items) oldest.set(project, Math.min(oldest.get(project) ?? Infinity, tsMs))
  return [...items].sort((a, b) => {
    const [p, q] = [a.subject.project, b.subject.project]
    return oldest.get(p)! - oldest.get(q)! || p.localeCompare(q) || a.tsMs - b.tsMs
  })
}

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
    const tsMs = tsMsOf(ev)
    const cleared = recentClearedAt[ev.projectId]
    if (cleared !== undefined && tsMs <= cleared) continue

    const m = metaOf(ev)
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
      if (liveSession && silentIdleGeneration(liveSession) === generation) continue
    }

    if (liveOutOfRecent.has(generation) || readyGenerations.has(generation)) continue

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

/** The key of each session to that of its parent, which can be in another project. */
function buildParentMap(sessions: LiveSession[]): Map<string, string> {
  const keyByName = new Map(sessions.map((s) => [s.name, liveKey(s.project, s.name)]))
  return new Map(sessions.flatMap((s) => {
    const parent = s.parentSession && keyByName.get(s.parentSession)
    return parent ? [[liveKey(s.project, s.name), parent] as const] : []
  }))
}

function sessionRollupKeys(sessionKeys: string[], parents: Map<string, string>): Set<string> {
  const keys = new Set<string>()
  for (const key of sessionKeys) {
    let cur: string | undefined = key
    while (cur && !keys.has(cur)) {
      keys.add(cur)
      cur = parents.get(cur)
    }
  }
  return keys
}

function buildBadges(
  needsYou: AttentionItem[],
  ready: AttentionItem[],
  parents: Map<string, string>,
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
    add(global, color)
    if (item.subject.kind === 'sessions') return
    const proj = item.subject.project
    byProject.set(proj, add(byProject.get(proj) ?? { count: 0, color: null }, color))

    const names =
      item.subject.kind === 'session' ? [item.subject.sessionName] : item.subject.sessionNames
    for (const key of sessionRollupKeys(names.map((name) => liveKey(proj, name)), parents)) {
      bySession.set(key, add(bySession.get(key) ?? { count: 0, color: null }, color))
    }
  }

  for (const it of needsYou) account(it)
  for (const it of ready) account(it)

  return { badgesByProject: Object.fromEntries(byProject), badgesBySession: Object.fromEntries(bySession), global }
}

/** A push has room for 4 KB, and a label can have 1000 characters. */
const TASK_MAX_CHARS = 100

function withTask(item: AttentionItem, live: LiveIndex): AttentionItem {
  const { subject } = item
  if (subject.kind !== 'session') return item
  const task = live.sessionByKey.get(liveKey(subject.project, subject.sessionName))?.task
  return task ? { ...item, subject: { ...subject, task: clampText(task, TASK_MAX_CHARS) } } : item
}

export function projectAttention(input: ProjectionInput): AttentionSnapshot {
  const live = buildLiveIndex(input)
  const classified = classifyAct(input, live)
  const open = classified.filter((c) => c.disposition === 'NEEDS_YOU').map((c) => c.item)
  // A limit can stay for days: a question comes first.
  const needsYou = [...byWait(open.filter((item) => item.type !== 'session_limit')), ...byWait(askItems(input.sessions)), ...open.filter((item) => item.type === 'session_limit')]
  const liveOutOfRecent = new Set(
    classified.filter((c) => c.disposition !== 'ACKED').map((c) => c.item.generation),
  )

  const ready = byWait(buildReview(input))
  const readyGenerations = new Set(ready.map((i) => i.generation))

  const recent = buildHistory(input, live, liveOutOfRecent, readyGenerations)

  const suppressed = classified.filter((c) => c.disposition === 'SUPPRESSED').map((c) => c.item.generation)
  const withParent = input.sessions.filter((s) => s.blockReason === 'permission' && s.statusEnteredAt !== undefined
    && suppressed.includes(sessionGenerationId('session_blocked', s.project, s.name, s.statusEnteredAt)))
    .map((s) => liveKey(s.project, s.name))

  const badges = buildBadges(needsYou, ready, buildParentMap(input.sessions))

  const named = (rows: AttentionItem[]) => rows.map((item) => withTask(item, live))

  return { needsYou: named(needsYou), ready: named(ready), recent: named(recent), ...badges, hidden: [...hiddenQuestions(input.sessions), ...suppressed], withParent }
}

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
      const s = live.sessionByKey.get(liveKey(it.subject.project, it.subject.sessionName))
      meta = { exitCode: s?.exitCode, blockReason: s?.blockReason, notice: s?.notice }
    } else if (it.subject.kind === 'sessions') {
      meta = { notice: it.message }
    } else {
      const t = live.taskByKey.get(liveKey(it.subject.project, it.subject.taskId))
      meta = { agents: it.subject.sessionNames, notice: t?.notice }
    }
    out.push({ type: it.type, generation: it.generation, subject: it.subject, meta, tsMs: it.tsMs })
  }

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
