import { chatOwner, getChatSession, updateChatSession, type ChatOwner, type ChatSession, type ReadingPlace } from './sessionStore'
import { offsetOf, offsetOfPlace, type Transcript } from './transcript'

const KEPT_ITEMS = 60
const KEPT_CHATS = 10
/** With more than this below the place where the user read, a chat opens at its end. */
const KEPT_READING_ITEMS = 5000

let closed: ChatOwner[] = []
const open = new Set<ChatOwner>()

/** Cut between two log records, so that `start` is the start of a line, where an older page can
 * end. */
export function newestPart(page: Transcript, from = Infinity): Transcript {
  const oldest = page.items.at(-KEPT_ITEMS)
  if (!oldest) return page
  const start = Math.min(offsetOf(oldest), from)
  const items = page.items.filter(item => offsetOf(item) >= start)
  return items.length === page.items.length ? page : { ...page, items, start }
}

function keptPart(page: Transcript, place: ReadingPlace | null): Pick<ChatSession, 'page' | 'place'> {
  const part = newestPart(page, place ? offsetOfPlace(place.key, place.frozen.end) : undefined)
  return part.items.length <= KEPT_READING_ITEMS ? { page: part, place } : { page: newestPart(page), place: null }
}

/** The page of a chat that a sent message waits on stays whole, so call this also when a message
 * can have ended behind a closed chat. */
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
