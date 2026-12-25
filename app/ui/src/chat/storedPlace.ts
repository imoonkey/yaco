// The place where the user reads, over a reload: a phone drops a page in the background. Only in
// this window, and without any text.
import { toBlocks, visibleItems, type ChatBlock, type Transcript } from './transcript'
import type { ReadingPlace } from './sessionStore'

interface StoredPlace {
  logId: string
  /** The end of the log that the user had, so that what came later is behind the arrow. */
  end: number
  key: string
  top: number
  openRows: string[]
}

const storageKey = (handle: string) => `yaco-chat-place:${handle}`

export function storePlace(handle: string, logId: string | null, place: ReadingPlace | null): void {
  try {
    if (!place || logId === null) return sessionStorage.removeItem(storageKey(handle))
    const { key, top, frozen, openRows } = place
    sessionStorage.setItem(storageKey(handle), JSON.stringify({ logId, end: frozen.end, key, top, openRows: [...openRows] } satisfies StoredPlace))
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
const isTurnLine = (block: ChatBlock): boolean => block.kind === 'message' && block.item.kind === 'turn_end'

/** `wait`: an older page has it. Null: another log, or nothing is left there. With more of the log
 * read, a group of tools can start earlier, so the block that has the key now counts. */
export function placeIn(page: Transcript, { logId, end, key, top, openRows }: StoredPlace): ReadingPlace | 'wait' | null {
  if (page.logId !== logId) return null
  const at = Number.parseInt(key, 10)
  if (page.start > at) return 'wait'
  const blocks = toBlocks(visibleItems(page.items, end), page.items)
  const block = blocks.find(block => block.key === key) ?? blocks.findLast(block => !isTurnLine(block) && Number.parseInt(block.key, 10) <= at)
  return block ? { epoch: page.epoch, frozen: { end, sent: [], preview: null }, openRows: new Set(openRows), key: block.key, top } : null
}
