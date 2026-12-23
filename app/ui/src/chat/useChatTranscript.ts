// The live transcript of one session: a single request loop over its chat pages.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fetchChatPage } from '../hooks/useApi'
import { mergeNewer, mergeOlder, type Transcript } from './transcript'

const BUSY_POLL_MS = 1000
const IDLE_POLL_MS = 4000
/** Between two older pages: time for the list to tell that it has enough. */
const OLDER_PAUSE_MS = 50

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => !document.hidden)
}

export interface TranscriptOptions {
  visible: boolean
  /** Something is about to be logged: poll faster. */
  busy: boolean
  /** Read older pages too, until this is false. */
  wantOlder: boolean
  /** Called with the transcript after each read that changed it. Must be stable. */
  onRead: (transcript: Transcript) => void
  /** Offset that the first read must reach back to, or null for the newest page.
   *  Must be stable. */
  firstAfter: () => number | null
}

/** Reads `handle` while `visible`. A change of an option starts the loop again at
 *  once and drops a request in flight. The state is one session's: key the component
 *  that calls this by handle. */
export function useChatTranscript(handle: string, { visible, busy, wantOlder, onRead, firstAfter }: TranscriptOptions): {
  /** Null until the first page arrives. */
  page: Transcript | null
  /** The last request failed; what was read stays. */
  failed: boolean
} {
  const [page, setPage] = useState<Transcript | null>(null)
  const [failed, setFailed] = useState(false)
  const held = useRef<Transcript | null>(null)
  const documentVisible = useDocumentVisible()
  const polling = visible && documentVisible

  useEffect(() => {
    if (!polling) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const hold = (next: Transcript | null) => {
      if (next === held.current) return
      held.current = next
      setPage(next)
      if (next) onRead(next)
    }

    /** True when a page was read. */
    const readOlder = async (): Promise<boolean> => {
      const current = held.current
      if (!wantOlder || !current || current.start === 0) return false
      const older = await fetchChatPage(handle, { before: current.start }, abort.signal)
      if (!abort.signal.aborted) hold(mergeOlder(current, older))
      return true
    }
    const readNewer = async (): Promise<void> => {
      const current = held.current
      const after = current ? current.end : firstAfter()
      const newer = await fetchChatPage(handle, after === null ? null : { after }, abort.signal)
      if (!abort.signal.aborted) hold(mergeNewer(current, newer))
    }
    // Two steps with a failure each: history that cannot be read must not hold up
    // the replies.
    const run = async (): Promise<void> => {
      const [older] = await Promise.allSettled([readOlder()])
      if (abort.signal.aborted) return
      const [newer] = await Promise.allSettled([readNewer()])
      if (abort.signal.aborted) return
      const anyFailed = older.status === 'rejected' || newer.status === 'rejected'
      setFailed(anyFailed)
      const pause = busy ? BUSY_POLL_MS : IDLE_POLL_MS
      const readMore = older.status === 'fulfilled' && older.value
      timer = setTimeout(run, anyFailed ? IDLE_POLL_MS : readMore ? OLDER_PAUSE_MS : pause)
    }
    void run()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [handle, polling, busy, wantOlder, onRead, firstAfter])

  return { page, failed }
}
