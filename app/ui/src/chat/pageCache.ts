// What a closed chat keeps of its log, so that it is drawn at once when it opens again.
// -> See: doc/main/app/ui/chat-view.md
import { getChatSession, updateChatSession } from './sessionStore'
import { offsetOf, type Transcript } from './transcript'

/** About one page of the server. */
const KEPT_ITEMS = 60
const KEPT_CHATS = 10

/** The closed chats that hold a page, the last closed at the end. */
let closed: string[] = []

/** The newest items of `page`. It is cut between two log records: `start` is then the
 *  start of a line, where an older page can end. */
export function newestPart(page: Transcript): Transcript {
  const oldest = page.items.at(-KEPT_ITEMS)
  if (!oldest) return page
  const start = offsetOf(oldest)
  const items = page.items.filter(item => offsetOf(item) >= start)
  return items.length === page.items.length ? page : { ...page, items, start }
}

/** Bring the closed chats down to what they may keep. The page of a chat that was closed
 *  away from its end stays whole. So does one that a sent message waits on, so call this also when a message can have ended behind a closed chat. */
export function trimClosedPages(): void {
  const settled = closed.filter(handle => getChatSession(handle).sent.length === 0)
  const dropped = settled.slice(0, -KEPT_CHATS)
  for (const handle of settled) {
    if (dropped.includes(handle)) updateChatSession(handle, () => ({ page: null, place: null }))
    else updateChatSession(handle, ({ page, place }) => ({ page: page && !place ? newestPart(page) : page }))
  }
  closed = closed.filter(handle => !dropped.includes(handle))
}

/** Hold the whole page of `handle` while its chat is open. Returns the release. */
export function holdPage(handle: string): () => void {
  closed = closed.filter(other => other !== handle)
  return () => {
    closed = [...closed.filter(other => other !== handle), handle]
    trimClosedPages()
  }
}
