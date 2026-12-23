// Unsent composer text by session. It lives outside the pane, so a switch of view
// or tab keeps it, and a failed send can return its text to a pane that is gone.
import { useSyncExternalStore } from 'react'

const drafts = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const getDraft = (handle: string): string => drafts.get(handle) ?? ''

export function setDraft(handle: string, text: string): void {
  if (text) drafts.set(handle, text)
  else drafts.delete(handle)
  for (const listener of listeners) listener()
}

/** Join two pieces of text that the user wrote apart. */
export function joinDraft(first: string, second: string): string {
  return first && second ? `${first.trimEnd()}\n${second}` : first || second
}

export function useDraft(handle: string): string {
  return useSyncExternalStore(subscribe, () => getDraft(handle))
}
