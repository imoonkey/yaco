// What the user has under way in a session: the unsent draft, the messages that the
// log does not show yet, and the Stop lock. It lives outside the pane, so a switch
// of view or tab keeps it.
import { useCallback, useSyncExternalStore } from 'react'
import type { SentMessage } from './transcript'

export interface ChatSession {
  draft: string
  sent: SentMessage[]
  /** The log that was read last; `sent` is checked against it. */
  logId: string | null
  /** The state of the session in which Stop was tapped; null when it can be again. */
  stoppedAt: string | null
}

const EMPTY: ChatSession = { draft: '', sent: [], logId: null, stoppedAt: null }
const sessions = new Map<string, ChatSession>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const getChatSession = (handle: string): ChatSession => sessions.get(handle) ?? EMPTY

export function updateChatSession(handle: string, change: (session: ChatSession) => Partial<ChatSession>): void {
  const session = getChatSession(handle)
  const next = { ...session, ...change(session) }
  if ((Object.keys(next) as (keyof ChatSession)[]).every(key => next[key] === session[key])) return
  sessions.set(handle, next)
  for (const listener of listeners) listener()
}

export function useChatSession(handle: string): ChatSession {
  return useSyncExternalStore(subscribe, useCallback(() => getChatSession(handle), [handle]))
}

/** Join two pieces of text that the user wrote apart. */
export function joinDraft(first: string, second: string): string {
  return first && second ? `${first.trimEnd()}\n${second}` : first || second
}
