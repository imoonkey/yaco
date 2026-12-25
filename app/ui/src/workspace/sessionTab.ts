// Outside the Sessions panel: Chat opens the history also while the panel is not mounted.
import { useSyncExternalStore } from 'react'

export type SessionTab = 'live' | 'history'

let tab: SessionTab = 'live'
const listeners = new Set<() => void>()

export function setSessionTab(next: SessionTab): void {
  tab = next
  for (const listener of listeners) listener()
}

export const useSessionTab = (): SessionTab => useSyncExternalStore(
  (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  () => tab,
)
