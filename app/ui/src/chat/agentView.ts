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

/** Until the user picks one, a phone shows the chat and a desktop the terminal. */
const defaultView = (isMobile: boolean): AgentView => (isMobile ? 'chat' : 'terminal')

export function toggleAgentView(isMobile: boolean): void {
  setAgentView((storedView() ?? defaultView(isMobile)) === 'chat' ? 'terminal' : 'chat')
}

/** The view of every agent pane. */
export function useAgentView(): AgentView {
  const stored = useSyncExternalStore(subscribe, storedView)
  const isMobile = useIsMobile()
  return stored ?? defaultView(isMobile)
}

/** A shell has no transcript, so it is always a terminal. */
export function hasChat(provider: string | undefined): boolean {
  return provider !== undefined && provider !== 'shell'
}

/** Whether a pane shows the chat of its session. Which of the two an unlisted session
 *  gets is not known yet. A terminal would attach to tmux, so in the chat view it
 *  waits for the list. */
export function showsChat(view: AgentView, session: { provider: string } | null | undefined): boolean {
  return view === 'chat' && (!session || hasChat(session.provider))
}
