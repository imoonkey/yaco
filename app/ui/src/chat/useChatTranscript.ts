// The live transcript of one session: a single request loop over its chat pages.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fetchChatPage } from '../hooks/useApi'
import { mergeNewer, mergeOlder, type ChatPage } from './transcript'

const BUSY_POLL_MS = 1000
const IDLE_POLL_MS = 4000

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

export interface ChatTranscript {
  /** Null until the first page arrives. */
  page: ChatPage | null
  /** The last request failed; what was read stays. */
  failed: boolean
  loadingOlder: boolean
  loadOlder: () => void
}

/** Reads `handle` while `visible`, faster while `busy`. A change of any input
 *  starts the loop again at once, and drops a request in flight. The state is one
 *  session's: key the component that calls this by handle. */
export function useChatTranscript(handle: string, visible: boolean, busy: boolean): ChatTranscript {
  const [page, setPage] = useState<ChatPage | null>(null)
  const [failed, setFailed] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const held = useRef<ChatPage | null>(null)
  const documentVisible = useSyncExternalStore(subscribeVisibility, () => !document.hidden)
  const polling = visible && documentVisible

  useEffect(() => {
    if (!polling) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const hold = (next: ChatPage | null) => {
      held.current = next
      setPage(next)
    }

    const request = async (): Promise<void> => {
      const current = held.current
      if (loadingOlder && current) {
        const older = await fetchChatPage(handle, { before: current.start }, abort.signal)
        if (abort.signal.aborted) return
        hold(mergeOlder(current, older))
        setLoadingOlder(false)
      } else {
        const newer = await fetchChatPage(handle, current && { after: current.end }, abort.signal)
        if (abort.signal.aborted) return
        hold(mergeNewer(current, newer))
      }
      setFailed(false)
    }
    const run = async (): Promise<void> => {
      let delay = busy ? BUSY_POLL_MS : IDLE_POLL_MS
      try {
        await request()
      } catch {
        if (abort.signal.aborted) return
        setFailed(true)
        delay = IDLE_POLL_MS
      }
      if (!abort.signal.aborted) timer = setTimeout(run, delay)
    }
    void run()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [handle, polling, busy, loadingOlder])

  const loadOlder = useCallback(() => setLoadingOlder(true), [])
  return { page, failed, loadingOlder, loadOlder }
}
