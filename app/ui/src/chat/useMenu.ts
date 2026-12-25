// A menu of the TUI has no hook. Each look costs the server a process, so somebody asks for the
// first one, and more follow only while a menu is open and seen.
import { useCallback, useEffect } from 'react'
import { fetchMenu } from '../hooks/useApi'
import type { OpenMenu } from '../types'
import { setAgentView } from './agentView'
import { updateChatSession } from './sessionStore'
import { useDocumentVisible } from './useChatTranscript'

const CHAT_POLL_MS = 2000
const TERMINAL_POLL_MS = 700
const SECOND_LOOK_MS = 200

async function look(handle: string): Promise<OpenMenu | null | undefined> {
  try {
    return await fetchMenu(handle)
  } catch (e) {
    console.warn('[chat] cannot read what the terminal shows:', e)
    return undefined
  }
}

function usePoll(run: (() => Promise<void>) | null, ms: number): void {
  const active = useDocumentVisible() && run !== null
  useEffect(() => {
    if (!active) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let ended = false
    const next = () => {
      timer = setTimeout(() => void run().then(() => { if (!ended) next() }), ms)
    }
    next()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [active, run, ms])
}

export function useMenu(handle: string, menu: OpenMenu | null, visible: boolean): () => Promise<void> {
  const check = useCallback(async () => {
    const now = await look(handle)
    if (now !== undefined) updateChatSession(handle, () => ({ menu: now }))
  }, [handle])
  usePoll(menu !== null && visible ? check : null, CHAT_POLL_MS)
  return check
}

/** The sessions whose menu sent the user to the terminal. */
const visited = new Set<string>()

export function visitTerminal(handle: string): void {
  visited.add(handle)
  setAgentView('terminal')
}

/** The user is in Chat again when the menu closes. A switch by hand ends the visit. */
export function useReturnToChat(handle: string, showsTerminal: boolean): void {
  const check = useCallback(async () => {
    // Two looks: a repaint can leave the screen empty for a moment.
    const isClosed = visited.has(handle) && await look(handle) === null
      && await new Promise(done => setTimeout(done, SECOND_LOOK_MS)).then(() => look(handle)) === null
    if (!isClosed || !visited.delete(handle)) return
    updateChatSession(handle, () => ({ menu: null }))
    setAgentView('chat')
  }, [handle])
  useEffect(() => {
    if (showsTerminal) return () => { visited.delete(handle) }
  }, [handle, showsTerminal])
  usePoll(showsTerminal && visited.has(handle) ? check : null, TERMINAL_POLL_MS)
}
