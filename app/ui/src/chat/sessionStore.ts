// Outside the pane, so that a switch of view or tab keeps it. Draft, images, half-made answers and sent
// messages are also in localStorage: a message that waits in the TUI may be in no log.
import { useCallback, useSyncExternalStore } from 'react'
import type { OpenMenu } from '../types'
import { movePlaces, storePlace } from './storedPlace'
import type { FrozenTail, HeldInput, SentMessage, Transcript } from './transcript'

export interface ChatSession {
  draft: string
  images: string[]
  uploading: number
  imageError: string | null
  /** The browser does not keep the images: a reload loses them. */
  imagesUnsaved: boolean
  sent: SentMessage[]
  page: Transcript | null
  place: ReadingPlace | null
  /** The end of the log when the user left the chat, or of what was held then. */
  leftAt: Pick<NewsMark, 'logId' | 'end' | 'sawLive'> | null
  news: NewsMark | null
  endRequests: number
  /** The state of the session in which Stop was tapped: one Escape for each. */
  stoppedAt: string | null
  stopping: boolean
  held: HeldInput | null
  /** A menu of the TUI that has the keys, as far as somebody looked. */
  menu: OpenMenu | null
  choices: Record<string, PromptChoice[]>
  /** The prompt whose answer possibly did not arrive. Its card can be gone before that is known. */
  unsureAnswer: string | null
}

export interface ReadingPlace {
  epoch: number
  frozen: FrozenTail
  openRows: ReadonlySet<string>
  key: string
  top: number
}

/** What the log got from `end` on, and until that time, is new to the user. */
export interface NewsMark {
  logId: string | null
  end: number
  until: number
  /** The row that was marked before. Its line stays when nothing came. */
  before: string | null
  /** The first answer after `end` was on the screen before the log had it. */
  sawLive?: boolean
}

export interface PromptChoice {
  options: number[]
  other: boolean
  text: string
}

export const NO_CHOICE: PromptChoice = { options: [], other: false, text: '' }
export const isComplete = ({ options, other, text }: PromptChoice) => (other ? text.trim() !== '' : options.length > 0)

/** `choice` after a tap on an option. */
export function withOption({ multiSelect }: { multiSelect: boolean }, choice: PromptChoice, index: number): PromptChoice {
  if (!multiSelect) return { ...choice, options: [index], other: false }
  const { options: held } = choice
  return { ...choice, options: held.includes(index) ? held.filter(i => i !== index) : [...held, index] }
}

const EMPTY: ChatSession = { draft: '', images: [], uploading: 0, imageError: null, imagesUnsaved: false, sent: [], page: null, place: null, leftAt: null, news: null, endRequests: 0, stoppedAt: null, stopping: false, held: null, menu: null, choices: {}, unsureAnswer: null }
const sessions = new Map<string, ChatSession>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const draftKey = (handle: string) => `yaco-chat-draft:${handle}`
const sentKey = (handle: string) => `yaco-chat-sent:${handle}`

const imagesKey = (handle: string) => `yaco-chat-images:${handle}`
const uploadingKey = (handle: string) => `yaco-chat-uploading:${handle}`
const choicesKey = (handle: string) => `yaco-chat-choices:${handle}`

function loadList<T>(key: string): T[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as T[]
  } catch (e) {
    console.warn(`[chat] cannot read ${key}:`, e)
    return []
  }
}

/** The answer to a request that was out at the reload never comes: the log decides. One that waited
 * for a denial possibly never went out, and one that Edit took back is possibly only here. */
const loadSent = (handle: string): SentMessage[] =>
  loadList<SentMessage>(sentKey(handle)).filter(m => !m.seen)
    .map(({ waits, ...m }) => (m.state === 'sending' || m.returns ? { ...m, state: waits || m.returns ? 'unconfirmed' : 'pending' } : m))

type Choices = ChatSession['choices']
const loadChoices = (handle: string): Choices => Object.fromEntries(loadList<[string, PromptChoice[]]>(choicesKey(handle)))
/** A prompt that ends in the terminal leaves its entry, so only the newest are stored. */
const choicesJson = (choices: Choices) => toJson(Object.entries(choices).slice(-5))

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
    choices: loadChoices(handle),
  }
  sessions.set(handle, session)
  return session
}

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
  write(choicesKey(handle), next.choices !== session.choices, choicesJson(next.choices))
  // Without a page the cache dropped it, and the place is still good for a new read.
  if (next.place !== session.place && next.page) storePlace(handle, next.page.logId, next.place)
  next.imagesUnsaved = (next.images.length > 0 && unsaved.has(imagesKey(handle)))
    || (next.sent.some(m => m.images?.length) && unsaved.has(sentKey(handle)))
  sessions.set(handle, next)
  if (next.uploading !== session.uploading) save(uploadingKey(handle), next.uploading > 0 ? '1' : '')
  for (const listener of listeners) listener()
}

/** Who a job works for, that can end after a rename. */
export interface ChatOwner { name: string }
const owners = new Map<string, ChatOwner>()

export function chatOwner(handle: string): ChatOwner {
  let owner = owners.get(handle)
  if (!owner) owners.set(handle, owner = { name: handle })
  return owner
}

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
    choices: isNewest(choicesKey(handle), choicesJson(session.choices)) ? session.choices : loadChoices(handle),
  }
}

function takeOut(handle: string, isStored: boolean) {
  const owner = owners.get(handle)
  const session = isStored ? withStored(handle, getChatSession(handle)) : sessions.get(handle)
  if (isStored) for (const keyOf of [draftKey, sentKey, imagesKey, uploadingKey, choicesKey]) save(keyOf(handle), '')
  sessions.delete(handle)
  owners.delete(handle)
  return { session, owner }
}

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
    leftAt: present.leftAt ?? moved.leftAt,
    news: present.news ?? moved.news,
  }
}

/** `stored` are the renames for which this window moves what the browser stores: all windows
 * share that, and one moves it. A rename can be reported twice, so a name with nothing replaces
 * nothing. */
export function renameChatSessions(renames: ReadonlyMap<string, string>, stored: ReadonlyMap<string, string>): void {
  movePlaces(renames)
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
    if (!hasWork(session)) updateChatSession(to, () => ({ page: present.page ?? session.page, place: present.place ?? session.place, leftAt: present.leftAt ?? session.leftAt, news: present.news ?? session.news }))
    else if (isStored) updateChatSession(to, () => (hasWork(present) ? join(present, session) : session))
    else sessions.set(to, { ...join(present, session), draft: present.draft, images: present.images })
  }
  for (const listener of listeners) listener()
}

export function showChatEnd(handle: string): void {
  storePlace(handle, null, null) // A chat that was not open since the reload has it only there.
  updateChatSession(handle, ({ endRequests }) => ({ place: null, endRequests: endRequests + 1 }))
}

export function useChatSession(handle: string): ChatSession {
  return useSyncExternalStore(subscribe, useCallback(() => getChatSession(handle), [handle]))
}

export function joinDraft(first: string, second: string): string {
  return first && second ? `${first.trimEnd()}\n${second}` : first || second
}
