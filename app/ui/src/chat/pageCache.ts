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

/** Hold the whole page of `handle` while its chat is open. Returns the release. A page
 *  that a sent message waits on stays whole. */
export function holdPage(handle: string): () => void {
  closed = closed.filter(other => other !== handle)
  return () => {
    updateChatSession(handle, s => (s.page && s.sent.length === 0 ? { page: newestPart(s.page) } : {}))
    closed = [...closed.filter(other => other !== handle), handle]
    const dropped = closed.filter(other => getChatSession(other).sent.length === 0).slice(0, -KEPT_CHATS)
    for (const other of dropped) updateChatSession(other, () => ({ page: null }))
    closed = closed.filter(other => !dropped.includes(other))
  }
}
