// The place where the user reads, over a reload: a phone drops a page in the background. Only in
// this window, and without any text.
import { LIVE_ANSWER, toBlocks, visibleItems, type Transcript } from './transcript'
import { foldTurns, loggedPlace, type ChatRow } from './turnFold'
import type { ReadingPlace } from './sessionStore'

interface StoredPlace {
  logId: string
  /** The end of the log that the user had, so that what came later is behind the arrow. */
  end: number
  key: string
  top: number
  openRows: string[]
  /** Absent in a place that an older page stored. */
  working?: string[]
}

const storageKey = (handle: string) => `yaco-chat-place:${handle}`

export function storePlace(handle: string, logId: string | null, place: ReadingPlace | null): void {
  try {
    if (!place || logId === null) return sessionStorage.removeItem(storageKey(handle))
    const { key, top, frozen, openRows } = place
    sessionStorage.setItem(storageKey(handle), JSON.stringify({ logId, end: frozen.end, key, top, openRows: [...openRows], working: [...frozen.working ?? []] } satisfies StoredPlace))
  } catch (e) {
    console.warn('[chat] cannot store the reading place:', e) // The chat then opens at its end.
  }
}

export function storedPlace(handle: string): StoredPlace | null {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey(handle)) ?? 'null') as StoredPlace | null
  } catch (e) {
    console.warn('[chat] cannot read the reading place:', e)
    return null
  }
}

/** Each window moves its own. All are read first: a new name can be the old name of another one. */
export function movePlaces(renames: ReadonlyMap<string, string>): void {
  try {
    const moved = [...renames].map(([from, to]) => ({ from, to, value: sessionStorage.getItem(storageKey(from)) }))
    for (const { from } of moved) sessionStorage.removeItem(storageKey(from))
    for (const { to, value } of moved) if (value !== null) sessionStorage.setItem(storageKey(to), value)
  } catch (e) {
    console.warn('[chat] cannot move the reading place:', e) // The draft must follow the rename all the same.
  }
}

/** It has the last key of its turn, and stands above the answer. */
const isTurnLine = (row: ChatRow): boolean => row.kind === 'message' && row.item.kind === 'turn_end'

/** `wait`: an older page has it. Null: another log, or nothing is left there. With more of the log
 * read, a group of tools can start earlier, so the block that has the key now counts. */
export function placeIn(page: Transcript, { logId, end, key, top, openRows, working: ids = [] }: StoredPlace): ReadingPlace | 'wait' | null {
  if (page.logId !== logId) return null
  const isLive = key === LIVE_ANSWER
  const at = isLive ? end : Number.parseInt(key, 10)
  if (page.start > at) return 'wait'
  const open = new Set(openRows)
  const working = new Set(ids)
  if (isLive) {
    const logged = loggedPlace(page, end, open, working)
    return logged && { epoch: page.epoch, frozen: { end: logged.end, sent: [], preview: null, working }, openRows: logged.openRows, key: logged.key, top }
  }
  const rows = foldTurns(toBlocks(visibleItems(page.items, end), page.items), working, page.start > 0)
    .flatMap(row => (row.kind === 'fold' && open.has(row.id) ? [row, ...row.blocks] : [row]))
  const row = rows.find(row => row.key === key) ?? rows.findLast(row => !isTurnLine(row) && Number.parseInt(row.key, 10) <= at)
  return row ? { epoch: page.epoch, frozen: { end, sent: [], preview: null, working }, openRows: open, key: row.key, top } : null
}
