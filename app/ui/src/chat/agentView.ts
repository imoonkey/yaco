// How agent sessions are shown on this device: the chat or the terminal.
import { useSyncExternalStore } from 'react'
import { useIsMobile } from '../hooks/useIsMobile'

export type AgentView = 'chat' | 'terminal'

const STORAGE_KEY = 'yaco-agent-view'
const listeners = new Set<() => void>()

function storedView(): AgentView | null {
  const value = localStorage.getItem(STORAGE_KEY)
  return value === 'chat' || value === 'terminal' ? value : null
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function setAgentView(view: AgentView): void {
  localStorage.setItem(STORAGE_KEY, view)
  for (const listener of listeners) listener()
}

/** The view of every agent pane. Until the user picks one, a phone shows the chat
 *  and a desktop the terminal. */
export function useAgentView(): AgentView {
  const stored = useSyncExternalStore(subscribe, storedView)
  const isMobile = useIsMobile()
  return stored ?? (isMobile ? 'chat' : 'terminal')
}

/** A shell has no transcript, so it is always a terminal. */
export function hasChat(provider: string | undefined): boolean {
  return provider !== undefined && provider !== 'shell'
}
