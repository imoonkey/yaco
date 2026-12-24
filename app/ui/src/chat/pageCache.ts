// What a closed chat keeps of its log, so that it is drawn at once when it opens again.
// -> See: doc/main/app/ui/chat-view.md
import { chatOwner, getChatSession, updateChatSession, type ChatOwner, type ChatSession, type ReadingPlace } from './sessionStore'
import { offsetOf, type Transcript } from './transcript'

/** About one page of the server. */
const KEPT_ITEMS = 60
const KEPT_CHATS = 10
/** With more than this below the place where the user read, a chat opens at its end. */
const KEPT_READING_ITEMS = 1000

/** The closed chats that hold a page, the last closed at the end. */
let closed: ChatOwner[] = []
const open = new Set<ChatOwner>()

/** The newest items of `page`, and all from the record at `from`. It is cut between two log
 *  records: `start` is then the start of a line, where an older page can end. */
export function newestPart(page: Transcript, from = Infinity): Transcript {
  const oldest = page.items.at(-KEPT_ITEMS)
  if (!oldest) return page
  const start = Math.min(offsetOf(oldest), from)
  const items = page.items.filter(item => offsetOf(item) >= start)
  return items.length === page.items.length ? page : { ...page, items, start }
}

/** What a closed chat keeps: also what is below the place where the user read, up to a limit. */
function keptPart(page: Transcript, place: ReadingPlace | null): Pick<ChatSession, 'page' | 'place'> {
  const part = newestPart(page, place ? Number.parseInt(place.key, 10) : undefined)
  return part.items.length <= KEPT_READING_ITEMS ? { page: part, place } : { page: newestPart(page), place: null }
}

/** Bring the closed chats down to what they may keep. The page of one that a sent message
 *  waits on stays whole, so call this also when a message can have ended behind a closed chat. */
export function trimClosedPages(): void {
  const openNames = new Set([...open].map(owner => owner.name)) // A rename can give a closed chat the name of an open one.
  const settled = closed.filter(({ name }) => !openNames.has(name) && getChatSession(name).sent.length === 0)
  const dropped = settled.slice(0, -KEPT_CHATS)
  for (const owner of settled) {
    if (dropped.includes(owner)) updateChatSession(owner.name, () => ({ page: null, place: null }))
    else updateChatSession(owner.name, ({ page, place }) => (page ? keptPart(page, place) : {}))
  }
  closed = closed.filter(owner => !dropped.includes(owner))
}

/** Hold the whole page of `handle` while its chat is open. Returns the release. */
export function holdPage(handle: string): () => void {
  const owner = chatOwner(handle)
  closed = closed.filter(other => other.name !== handle)
  open.add(owner)
  return () => {
    open.delete(owner)
    closed = [...closed.filter(other => other.name !== owner.name), owner]
    trimClosedPages()
  }
}
