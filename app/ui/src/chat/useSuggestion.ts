// The reply that the agent's TUI suggests in its empty input box. It is only on the
// screen, and each look costs the server a process, so this looks a few times after
// the session became idle and never polls.
import { useEffect, useState } from 'react'
import { fetchSuggestion } from '../hooks/useApi'
import { useDocumentVisible } from './useChatTranscript'

/** Claude shows it about 2 s after its reply. */
const LOOK_AFTER_MS = [1000, 3000, 8000]

/** `idleSince` names one idle period; null while there is none, or nobody looks. */
export function useSuggestion(handle: string, idleSince: string | null): string | null {
  const [found, setFound] = useState<{ since: string; text: string } | null>(null)
  const since = useDocumentVisible() ? idleSince : null

  useEffect(() => {
    if (since === null) return
    const abort = new AbortController()
    const look = async () => {
      try {
        const text = await fetchSuggestion(handle, abort.signal)
        if (text === null || abort.signal.aborted) return
        setFound({ since, text })
        stop()
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[chat] cannot read the suggested reply:', e)
      }
    }
    const timers = LOOK_AFTER_MS.map(ms => setTimeout(() => void look(), ms))
    const stop = () => {
      timers.forEach(clearTimeout)
      abort.abort()
    }
    return stop
  }, [handle, since])

  return found !== null && found.since === idleSince ? found.text : null
}
