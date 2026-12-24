// What the user has under way in a session: the unsent draft, the messages that the
// log does not show yet, and the Stop lock. It lives outside the pane, so a switch
// of view or tab keeps it. Draft, images and sent messages are also in localStorage,
// so a reload keeps them: a message that waits in the TUI may be in no log.
import { useCallback, useSyncExternalStore } from 'react'
import type { FrozenTail, HeldInput, SentMessage, Transcript } from './transcript'

export interface ChatSession {
  draft: string
  /** Names on the server of the images that go with the draft. */
  images: string[]
  /** Images on their way to the server. */
  uploading: number
  /** Why an image is not there. */
  imageError: string | null
  /** The browser does not keep the images: a reload loses them. */
  imagesUnsaved: boolean
  sent: SentMessage[]
  /** What was read last of the log; `sent` is checked against it. */
  page: Transcript | null
  /** Where the user read when the chat closed; null at its end. */
  place: ReadingPlace | null
  /** Grows with each request to show the end; an open chat goes there. */
  endRequests: number
  /** The state of the session in which Stop was tapped; null when it can be again. */
  stoppedAt: string | null
  /** A Stop is on its way to the terminal. */
  stopping: boolean
  /** A Stop left text in the input box of the terminal. Over when the agent answers again. */
  held: HeldInput | null
  /** What the user chose so far in each open prompt, by its id: one for each question. */
  choices: Record<string, PromptChoice[]>
  /** The prompt whose answer possibly did not arrive. Its card can be gone before that is known. */
  unsureAnswer: string | null
}

export interface ReadingPlace {
  /** Of the page that the keys are of. */
  epoch: number
  frozen: FrozenTail
  openRows: ReadonlySet<string>
  /** The block at the top of the visible area, and how far below that top it starts. */
  key: string
  top: number
}

export interface PromptChoice {
  options: number[]
  /** "Something else" is chosen. */
  other: boolean
  text: string
}

export const NO_CHOICE: PromptChoice = { options: [], other: false, text: '' }
export const isComplete = ({ options, other, text }: PromptChoice) => (other ? text.trim() !== '' : options.length > 0)

const EMPTY: ChatSession = { draft: '', images: [], uploading: 0, imageError: null, imagesUnsaved: false, sent: [], page: null, place: null, endRequests: 0, stoppedAt: null, stopping: false, held: null, choices: {}, unsureAnswer: null }
const sessions = new Map<string, ChatSession>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const draftKey = (handle: string) => `yaco-chat-draft:${handle}`
const sentKey = (handle: string) => `yaco-chat-sent:${handle}`

const imagesKey = (handle: string) => `yaco-chat-images:${handle}`
/** There while an upload runs. */
const uploadingKey = (handle: string) => `yaco-chat-uploading:${handle}`

function loadList<T>(key: string): T[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as T[]
  } catch (e) {
    console.warn(`[chat] cannot read ${key}:`, e)
    return []
  }
}

/** The answer to a request that was out at the reload never comes: the log decides. */
const loadSent = (handle: string): SentMessage[] =>
  loadList<SentMessage>(sentKey(handle)).filter(m => !m.seen).map(m => (m.state === 'sending' ? { ...m, state: 'pending' } : m))

/** The reload ended an upload: the image is lost, and the user must know. */
function loadImageError(handle: string): string | null {
  if (localStorage.getItem(uploadingKey(handle)) === null) return null
  save(uploadingKey(handle), '')
  return 'The reload stopped an upload. Attach the image again.'
}

export function getChatSession(handle: string): ChatSession {
  const held = sessions.get(handle)
  if (held) return held
  const session = {
    ...EMPTY,
    draft: localStorage.getItem(draftKey(handle)) ?? '',
    images: loadList<string>(imagesKey(handle)),
    imageError: loadImageError(handle),
    sent: loadSent(handle),
  }
  sessions.set(handle, session)
  return session
}

/** Keys whose last write failed. */
const unsaved = new Set<string>()

function save(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    unsaved.delete(key)
  } catch (e) {
    console.warn(`[chat] cannot save ${key}:`, e) // The storage is full; typing goes on.
    unsaved.add(key)
  }
}

const toJson = (list: unknown[]) => (list.length > 0 ? JSON.stringify(list) : '')

export function updateChatSession(handle: string, change: (session: ChatSession) => Partial<ChatSession>): void {
  const session = getChatSession(handle)
  const next = { ...session, ...change(session) }
  if ((Object.keys(next) as (keyof ChatSession)[]).every(key => next[key] === session[key])) return
  // Only what changed: another tab of the browser can have written the rest.
  const write = (key: string, changed: boolean, value: string) => {
    if (changed || unsaved.has(key)) save(key, value)
  }
  write(draftKey(handle), next.draft !== session.draft, next.draft)
  write(sentKey(handle), next.sent !== session.sent, toJson(next.sent))
  write(imagesKey(handle), next.images !== session.images, toJson(next.images))
  next.imagesUnsaved = (next.images.length > 0 && unsaved.has(imagesKey(handle)))
    || (next.sent.some(m => m.images?.length) && unsaved.has(sentKey(handle)))
  sessions.set(handle, next)
  if (next.uploading !== session.uploading) save(uploadingKey(handle), next.uploading > 0 ? '1' : '')
  for (const listener of listeners) listener()
}

/** Who a job works for, that can end after a rename. */
export interface ChatOwner { name: string }
const owners = new Map<string, ChatOwner>()

/** The session that has the name `handle` now. Its `name` follows a rename. */
export function chatOwner(handle: string): ChatOwner {
  let owner = owners.get(handle)
  if (!owner) owners.set(handle, owner = { name: handle })
  return owner
}

/** Something of the user, or a job that runs: more than what a chat only shows. */
const hasWork = ({ draft, images, uploading, sent, stopping, held, choices, unsureAnswer }: ChatSession): boolean =>
  draft !== '' || images.length + uploading + sent.length > 0 || stopping || held !== null || unsureAnswer !== null || Object.keys(choices).length > 0

/** `session` with what is stored of `handle`: another window can have written that last. */
function withStored(handle: string, session: ChatSession): ChatSession {
  const isNewest = (key: string, held: string) => unsaved.has(key) || (localStorage.getItem(key) ?? '') === held
  return {
    ...session,
    draft: isNewest(draftKey(handle), session.draft) ? session.draft : localStorage.getItem(draftKey(handle)) ?? '',
    images: isNewest(imagesKey(handle), toJson(session.images)) ? session.images : loadList<string>(imagesKey(handle)),
    sent: isNewest(sentKey(handle), toJson(session.sent)) ? session.sent : loadSent(handle),
  }
}

/** Take what this window holds of `handle`, and with `isStored` what the browser stores of it. */
function takeOut(handle: string, isStored: boolean) {
  const owner = owners.get(handle)
  const session = isStored ? withStored(handle, getChatSession(handle)) : sessions.get(handle)
  if (isStored) for (const keyOf of [draftKey, sentKey, imagesKey, uploadingKey]) save(keyOf(handle), '')
  sessions.delete(handle)
  owners.delete(handle)
  return { session, owner }
}

/** All of both: nothing that the user wrote is replaced. */
function join(present: ChatSession, moved: ChatSession): ChatSession {
  return {
    ...present,
    draft: joinDraft(present.draft, moved.draft),
    images: [...present.images, ...moved.images],
    uploading: present.uploading + moved.uploading,
    sent: [...present.sent.filter(m => !moved.sent.some(({ id }) => id === m.id)), ...moved.sent],
    stopping: present.stopping || moved.stopping,
    held: present.held ?? moved.held,
    choices: { ...moved.choices, ...present.choices },
    unsureAnswer: present.unsureAnswer ?? moved.unsureAnswer,
    page: present.page ?? moved.page,
    place: present.place ?? moved.place,
  }
}

/** Sessions have new names (old name → new name). `stored` are the renames for which this
 *  window moves what the browser stores: all windows share that, and one moves it. More than
 *  one source can report a rename: a name with nothing replaces nothing. */
export function renameChatSessions(renames: ReadonlyMap<string, string>, stored: ReadonlyMap<string, string>): void {
  // All are taken out first: a new name can be the old name of another one.
  const moves = [...renames].map(([from, to]) => ({ to, isStored: stored.get(from) === to, ...takeOut(from, stored.get(from) === to) }))
  for (const { to, isStored, session, owner } of moves) {
    if (owner) {
      owner.name = to
      owners.set(to, owner)
    }
    if (!session) continue
    const present = withStored(to, getChatSession(to))
    sessions.set(to, present)
    if (!hasWork(session)) updateChatSession(to, () => ({ page: present.page ?? session.page, place: present.place ?? session.place }))
    else if (isStored) updateChatSession(to, () => (hasWork(present) ? join(present, session) : session))
    else sessions.set(to, { ...join(present, session), draft: present.draft, images: present.images })
  }
  for (const listener of listeners) listener()
}

/** Show the end of the chat, now or when it opens. */
export const showChatEnd = (handle: string): void =>
  updateChatSession(handle, ({ endRequests }) => ({ place: null, endRequests: endRequests + 1 }))

export function useChatSession(handle: string): ChatSession {
  return useSyncExternalStore(subscribe, useCallback(() => getChatSession(handle), [handle]))
}

/** Join two pieces of text that the user wrote apart. */
export function joinDraft(first: string, second: string): string {
  return first && second ? `${first.trimEnd()}\n${second}` : first || second
}
