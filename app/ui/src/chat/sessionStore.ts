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
