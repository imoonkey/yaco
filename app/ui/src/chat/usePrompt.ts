// What a blocked agent asks. The records of the hooks have the text, and only the
// terminal knows which one is open, so each look costs the server a process: look only
// while the user can see it.
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPrompt } from '../hooks/useApi'
import type { ChatPrompt } from '../types'
import { useDocumentVisible } from './useChatTranscript'

const POLL_MS = 2000

export interface PromptReader {
  /** Null until the first look, and when the agent asks nothing. */
  prompt: ChatPrompt | null
  /** Look now, and return when the answer is shown. */
  reload(): Promise<void>
}

export function usePrompt(handle: string, visible: boolean): PromptReader {
  const [prompt, setPrompt] = useState<ChatPrompt | null>(null)
  const active = useDocumentVisible() && visible
  const looks = useRef(0)

  const look = useCallback(async (signal: AbortSignal) => {
    const order = ++looks.current
    try {
      const next = await fetchPrompt(handle, signal)
      if (order === looks.current && !signal.aborted) setPrompt(next)
    } catch (e) {
      if (!signal.aborted) console.warn('[chat] cannot read what the agent asks:', e)
    }
  }, [handle])

  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      await look(abort.signal)
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [active, look])

  return { prompt, reload: useCallback(() => look(new AbortController().signal), [look]) }
}
