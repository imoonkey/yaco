import { chatOwner, getChatSession, updateChatSession, type ChatOwner, type ChatSession } from './sessionStore'
import { offsetOf, offsetOfPlace, type Transcript } from './transcript'

const KEPT_ITEMS = 60
const KEPT_CHATS = 10
/** With more than this below the place where the user read, a chat opens at its end. */
const KEPT_READING_ITEMS = 5000

let closed: ChatOwner[] = []
const open = new Set<ChatOwner>()

/** With all from `from` on. Cut between two log records, so that `start` is the start of a line,
 * where an older page can end; `from` can be inside one. */
export function newestPart(page: Transcript, from = Infinity): Transcript {
  const oldest = page.items.at(-KEPT_ITEMS)
  if (!oldest) return page
  const first = page.items.findLast(item => offsetOf(item) <= from)
  if (!first) return page
  const start = Math.min(offsetOf(oldest), offsetOf(first))
  const items = page.items.filter(item => offsetOf(item) >= start)
  return items.length === page.items.length ? page : { ...page, items, start }
}

function keptPart({ page, place, sent }: ChatSession): Partial<ChatSession> {
  if (!page) return {}
  // What came since a message was sent decides if it arrived.
  const waiting = sent.filter(({ state, logId }) => state !== 'unconfirmed' && (logId ?? page.logId) === page.logId)
  const sentAt = Math.min(...waiting.map(({ after }) => after))
  const readAt = place ? offsetOfPlace(place.key, place.frozen.end) : Infinity
  const isFar = newestPart(page, readAt).items.length > KEPT_READING_ITEMS
  return { page: newestPart(page, isFar ? sentAt : Math.min(sentAt, readAt)), ...(isFar && { place: null }) }
}

function trimClosedPages(): void {
  const openNames = new Set([...open].map(owner => owner.name)) // A rename can give a closed chat the name of an open one.
  const shut = closed.filter(({ name }) => !openNames.has(name))
  const dropped = shut.filter(({ name }) => getChatSession(name).sent.length === 0).slice(0, -KEPT_CHATS)
  for (const owner of shut) updateChatSession(owner.name, dropped.includes(owner) ? () => ({ page: null, place: null }) : keptPart)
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
