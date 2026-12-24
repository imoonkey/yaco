import type { AttentionItem, AttentionSnapshot } from './attention-projection'

export const DEFAULT_FEED_LIMIT = 50
export const MAX_FEED_LIMIT = 200

const RECENT_DONE_MAX = 200

export type FeedPage = AttentionSnapshot & {
  nextBefore: string | null
  recentDone: { project: string; taskId: string }[]
}

/** Rows can have the same `tsMs`, so the generation is part of the cursor. It can hold ':'
 * itself: split at the FIRST one. */
export interface FeedCursor { tsMs: number; generation: string }

function encodeCursor(item: AttentionItem): string {
  return `${item.tsMs}:${item.generation}`
}

export function parseCursor(raw: string | undefined): FeedCursor | null {
  if (!raw) return null
  const sep = raw.indexOf(':')
  if (sep < 0) return null
  const tsMs = Number(raw.slice(0, sep))
  const generation = raw.slice(sep + 1)
  if (!Number.isFinite(tsMs) || !generation) return null
  return { tsMs, generation }
}

/** A total order, or the cursor skips rows with the same time. */
function compareRows(a: AttentionItem, b: AttentionItem): number {
  if (a.tsMs !== b.tsMs) return b.tsMs - a.tsMs
  return a.generation < b.generation ? 1 : a.generation > b.generation ? -1 : 0
}

function isAfterCursor(r: AttentionItem, cur: FeedCursor): boolean {
  if (r.tsMs !== cur.tsMs) return r.tsMs < cur.tsMs
  return r.generation < cur.generation
}

export function feedPage(snapshot: AttentionSnapshot, limit = DEFAULT_FEED_LIMIT, cursor: FeedCursor | null = null): FeedPage {
  const recent = [...snapshot.recent].sort(compareRows)
  const recentDone = recent.flatMap(({ type, subject }) =>
    type === 'task_done' && subject.kind === 'task' ? [{ project: subject.project, taskId: subject.taskId }] : []).slice(0, RECENT_DONE_MAX)
  const filtered = cursor ? recent.filter((r) => isAfterCursor(r, cursor)) : recent
  const page = filtered.slice(0, limit)
  const nextBefore = filtered.length > page.length && page.length > 0 ? encodeCursor(page[page.length - 1]) : null
  return { ...snapshot, recent: page, nextBefore, recentDone }
}
