import { buildSessionLineage, type SessionLineageRow } from './sessionLineage'
import type { AgentSession } from '../types'

/** What the attention feed says about a session: it is in "Needs you" or in "Your turn" of the bell,
 * or its parent has its permission request now, which is not in the bell. */
export interface SessionWait {
  kind: 'needs-you' | 'ready' | 'with-parent'
  since: number
}

export const SESSION_GROUPS = ['Pinned', 'Needs you', 'Your turn', 'Working', 'Quiet'] as const
export type SessionGroup = (typeof SESSION_GROUPS)[number]

/** A row with its place. Order, group and height stay the same while the pointer is on the list. */
export interface PlacedRow extends SessionLineageRow {
  group: SessionGroup
  /** Height of the row in lines of text. */
  lines: 1 | 2 | 3
  /** The session left the list, and its place stays empty. */
  gone?: boolean
  /** The session came while the places were held: it is below all groups. */
  late?: boolean
}

/** The name of a worker often has the worktree in it; an icon is then enough. */
export const namesWorktree = ({ name, worktree }: AgentSession): boolean => !!worktree && name.includes(worktree)

const NOTICE_LINE_CHARS = 40

/** Name and summary are on one line. Only what is for the user gets more: a question, a
 *  permission, a crash, an unread answer. */
function linesOf(session: AgentSession, wait: SessionWait | undefined): 1 | 2 | 3 {
  if (session.status === 'blocked' || session.status === 'crashed') {
    return (session.notice?.length ?? 0) > NOTICE_LINE_CHARS ? 3 : 2
  }
  return wait && session.notice ? 2 : 1
}

/** The group of sessions that stand together: the most urgent one decides. */
export function groupOf(waits: SessionWait['kind'][], statuses: AgentSession['status'][]): Exclude<SessionGroup, 'Pinned'> {
  if (waits.includes('needs-you')) return 'Needs you'
  if (waits.includes('ready')) return 'Your turn'
  return statuses.some(status => status !== 'idle' && status !== 'crashed') ? 'Working' : 'Quiet'
}

/** Each subtree is in the group of its most urgent member; a pinned root wins. The groups follow
 * the attention feed, so the list and the bell say the same. Those that wait are oldest first,
 * as in the bell. */
export function placeSessions(
  sessions: AgentSession[],
  isPinned: (name: string) => boolean,
  waitOf: (name: string) => SessionWait | undefined,
): PlacedRow[] {
  const subtrees: SessionLineageRow[][] = []
  for (const row of buildSessionLineage(sessions)) {
    if (row.depth === 0) subtrees.push([])
    subtrees.at(-1)!.push(row)
  }

  const placed = subtrees.map((rows) => {
    const waits = rows.flatMap(row => waitOf(row.session.name) ?? []).filter(wait => wait.kind !== 'with-parent')
    const urgent = waits.filter(wait => wait.kind === 'needs-you')
    const group: SessionGroup = isPinned(rows[0].session.name) ? 'Pinned'
      : groupOf(waits.map(wait => wait.kind), rows.map(({ session }) => session.status))
    const since = group === 'Needs you' || group === 'Your turn'
      ? Math.min(...(urgent.length > 0 ? urgent : waits).map(wait => wait.since))
      : 0
    return { group, since, rows: rows.map((row): PlacedRow => ({ ...row, group, lines: linesOf(row.session, waitOf(row.session.name)) })) }
  })
  return placed
    .sort((a, b) => SESSION_GROUPS.indexOf(a.group) - SESSION_GROUPS.indexOf(b.group) || a.since - b.since)
    .flatMap(({ rows }) => rows)
}

/**
 * The rows of `held` in their old places with the sessions of `fresh`. A session that left
 * keeps an empty place, a renamed one keeps its own, and a new one goes to the end.
 */
export function holdPlaces(held: PlacedRow[], fresh: PlacedRow[]): PlacedRow[] {
  const byName = new Map(fresh.map(row => [row.session.name, row]))
  const idOf = ({ session }: PlacedRow) => session.createdAt
  const byId = new Map(fresh.filter(row => idOf(row)).map(row => [idOf(row), row]))
  const taken = new Set<string>()
  const rows = held.map((row): PlacedRow => {
    const sameName = byName.get(row.session.name)
    const now = sameName && idOf(sameName) === idOf(row) ? sameName : byId.get(idOf(row)) ?? sameName
    if (!now || taken.has(now.session.name)) return row.gone ? row : { ...row, gone: true }
    taken.add(now.session.name)
    return { ...row, session: now.session, hasChildren: now.hasChildren, gone: false }
  })
  // Nothing is below the last rows, so an empty place there can go.
  while (rows.at(-1)?.late && rows.at(-1)!.gone) rows.pop()
  // A rename can show both names for a moment: the new one is no new session.
  const heldIds = new Set(rows.flatMap(row => row.gone ? [] : idOf(row) ?? []))
  for (const row of fresh) {
    if (!taken.has(row.session.name) && !heldIds.has(idOf(row) ?? '')) rows.push({ ...row, depth: 0, late: true })
  }
  return rows
}
