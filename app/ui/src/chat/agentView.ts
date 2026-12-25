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

const defaultView = (isMobile: boolean): AgentView => (isMobile ? 'chat' : 'terminal')

export const shownAgentView = (isMobile: boolean): AgentView => storedView() ?? defaultView(isMobile)

export function toggleAgentView(isMobile: boolean): void {
  setAgentView(shownAgentView(isMobile) === 'chat' ? 'terminal' : 'chat')
}

export function useAgentView(): AgentView {
  const stored = useSyncExternalStore(subscribe, storedView)
  const isMobile = useIsMobile()
  return stored ?? defaultView(isMobile)
}

export function hasChat(provider: string | undefined): boolean {
  return provider !== undefined && provider !== 'shell'
}

/** It is not known which view an unlisted session gets. A terminal would attach to tmux, so in
 * the chat view the pane waits for the list. */
export function showsChat(view: AgentView, session: { provider: string } | null | undefined): boolean {
  return view === 'chat' && (!session || hasChat(session.provider))
}
