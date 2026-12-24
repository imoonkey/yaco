// The live transcript of one session: a single request loop over its chat pages. The
// server signals new log content; the poll finds what a lost signal did not tell.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { fetchChatPage } from '../hooks/useApi'
import { addSSEListener } from '../hooks/useSSE'
import { needsOlder, type LiveTurn } from './live'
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
  /** Read the log of this subagent. No signal tells of it, so it is only polled. */
  agent?: string
  /** What an earlier mount read last; only the first render looks at it. */
  cached: Transcript | null
  visible: boolean
  /** Something is about to be logged: poll faster. */
  busy: boolean
  /** Read older pages too, until this is false. */
  wantOlder: boolean
  /** The same, in large pages: the user looks for something far back. */
  wantAll: boolean
  /** Called with the transcript after each read that changed it. Must be stable. */
  onRead: (transcript: Transcript) => void
}

/** Reads `handle` while `visible`. A change of an option starts the loop again at
 *  once and drops a request in flight. The state is one session's: key the component
 *  that calls this by handle. */
export function useChatTranscript(handle: string, { agent, cached, visible, busy, wantOlder, wantAll, onRead }: TranscriptOptions): {
  /** Null until the first page arrives, if there is no cached one. */
  page: Transcript | null
  /** What the agent did at the last read; null while the page is not current. */
  live: LiveTurn | null
  /** The page was read since the pane is on screen, and is not known to be of an old log.
   *  If not, the log can be longer or another one. */
  current: boolean
  /** The last request failed; what was read stays. */
  failed: boolean
} {
  const [page, setPage] = useState(cached)
  const [live, setLive] = useState<LiveTurn | null>(null)
  const [current, setCurrent] = useState(false)
  const [failed, setFailed] = useState(false)
  const held = useRef(cached)
  /** The turn of the last read, for the next one. */
  const turn = useRef<LiveTurn | null>(null)
  const documentVisible = useDocumentVisible()
  const polling = visible && documentVisible
  if (current && !polling) {
    setCurrent(false)
    setLive(null)
  }

  useEffect(() => {
    if (!polling) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // What is held is another log now. It stays on screen until its replacement is read.
    let stale = false
    /** A signal waits for the next run: one is at work, or the last one failed. */
    let holdSignals = false
    /** A signal came after the read of newer items began, so that read can have missed it. */
    let signaled = false
    /** An older page that failed is not asked for again before this time. */
    let olderRetryAt = 0
    const hold = (next: Transcript) => {
      if (next === held.current) return
      held.current = next
      setPage(next)
      onRead(next)
    }

    /** True when an older page was added. */
    const readOlder = async (): Promise<boolean> => {
      const current = held.current
      if (!current || current.start === 0 || !(wantOlder || wantAll || needsOlder(turn.current, current)) || Date.now() < olderRetryAt) return false
      const older = await fetchChatPage(handle, { before: current.start, ...(wantAll && { large: 1 }) }, abort.signal, agent)
      if (abort.signal.aborted) return false
      const joined = mergeOlder(current, older)
      if (joined) {
        hold(joined)
        return true
      }
      stale = true
      setCurrent(false)
      return false
    }
    const readNewer = async (): Promise<void> => {
      const current = held.current
      const { live: now, ...newer } = await fetchChatPage(handle, current && !stale ? { after: current.end } : null, abort.signal, agent)
      if (abort.signal.aborted) return
      stale = false
      hold(mergeNewer(current, newer))
      turn.current = now
      setLive(shown => (JSON.stringify(shown) === JSON.stringify(now) ? shown : now))
      setCurrent(true)
    }
    // Two steps with a failure each: history that cannot be read must not hold up
    // the replies.
    const run = async (): Promise<void> => {
      holdSignals = true
      const [older] = await Promise.allSettled([readOlder()])
      if (abort.signal.aborted) return
      if (older.status === 'rejected') olderRetryAt = Date.now() + IDLE_POLL_MS
      signaled = false
      const [newer] = await Promise.allSettled([readNewer()])
      if (abort.signal.aborted) return
      const newerFailed = newer.status === 'rejected'
      const anyFailed = newerFailed || Date.now() < olderRetryAt
      setFailed(anyFailed)
      holdSignals = newerFailed
      const pause = busy ? BUSY_POLL_MS : IDLE_POLL_MS
      const readMore = older.status === 'fulfilled' && older.value
      timer = setTimeout(run, signaled && !newerFailed ? 0 : anyFailed ? IDLE_POLL_MS : readMore ? OLDER_PAUSE_MS : pause)
    }
    const unlisten = addSSEListener('chat', ({ data }) => {
      if (data !== handle || agent !== undefined) return
      signaled = true
      if (holdSignals) return
      clearTimeout(timer)
      void run()
    })
    void run()
    return () => {
      unlisten()
      abort.abort()
      clearTimeout(timer)
    }
  }, [handle, agent, polling, busy, wantOlder, wantAll, onRead])

  return { page, live, current, failed }
}
