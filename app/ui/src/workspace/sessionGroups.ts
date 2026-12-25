import { buildSessionLineage, type SessionLineageRow } from './sessionLineage'
import { PENDING_SESSION_ID } from './sessionIds'
import type { AgentSession } from '../types'

/** What the attention feed says about a session: it is in "Needs you" or in "Your turn" of the bell. */
export interface SessionWait {
  kind: 'needs-you' | 'ready'
  /** When the wait began, in epoch ms. */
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

/** A longer notice gets a second line. */
const NOTICE_LINE_CHARS = 40

function linesOf(session: AgentSession, wait: SessionWait | undefined): 1 | 2 | 3 {
  if (session.status === 'blocked' || session.status === 'crashed') {
    return (session.notice?.length ?? 0) > NOTICE_LINE_CHARS ? 3 : 2
  }
  if (wait) return session.notice || session.summary ? 2 : 1
  return session.status !== 'idle' && (session.summary || (session.worktree && !namesWorktree(session))) ? 2 : 1
}

/**
 * Put each subtree in the group of its most urgent member; a pinned root wins. The groups
 * follow the attention feed, so the list and the bell say the same. Subtrees that wait are
 * in the order of the bell: the oldest wait first. The others keep the input order.
 */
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
    const waits = rows.flatMap(row => waitOf(row.session.name) ?? [])
    const urgent = waits.filter(wait => wait.kind === 'needs-you')
    const group: SessionGroup = isPinned(rows[0].session.name) ? 'Pinned'
      : urgent.length > 0 ? 'Needs you'
        : waits.length > 0 ? 'Your turn'
          : rows.some(({ session }) => session.status !== 'idle' && session.status !== 'crashed') ? 'Working'
            : 'Quiet'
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
  const idOf = ({ session: { sessionId } }: PlacedRow) => sessionId === PENDING_SESSION_ID ? undefined : sessionId
  const heldNames = new Set(held.map(row => row.session.name))
  const renamed = new Map(fresh.filter(row => idOf(row) && !heldNames.has(row.session.name)).map(row => [idOf(row), row]))
  const taken = new Set<string>()
  const rows = held.map((row): PlacedRow => {
    const now = byName.get(row.session.name) ?? renamed.get(idOf(row))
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
