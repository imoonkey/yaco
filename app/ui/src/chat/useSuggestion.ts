// The reply that the agent's TUI suggests in its empty input box. It is only on the
// screen, and each look costs the server a process, so an idle period gets a few looks
// in all, however often the pane is hidden, shown or mounted.
import { useEffect, useState } from 'react'
import { fetchSuggestion } from '../hooks/useApi'
import { useDocumentVisible } from './useChatTranscript'

/** Pauses before each look. Claude shows the reply about 2 s after its answer. */
const PAUSES_MS = [1000, 2000, 5000]

interface IdlePeriod {
  since: string
  looks: number
  text: string | null
}
const periods = new Map<string, IdlePeriod>()

/** `idleSince` names one idle period; null while there is none, or nobody looks. */
export function useSuggestion(handle: string, idleSince: string | null): string | null {
  const [found, setFound] = useState<IdlePeriod | null>(null)
  const since = useDocumentVisible() ? idleSince : null

  useEffect(() => {
    if (since === null) return
    const held = periods.get(handle)
    const period = held?.since === since ? held : { since, looks: 0, text: null }
    periods.set(handle, period)
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = () => {
      if (abort.signal.aborted) return
      if (period.text !== null) setFound(period)
      else if (period.looks < PAUSES_MS.length) timer = setTimeout(() => void look(), PAUSES_MS[period.looks])
    }
    const look = async () => {
      period.looks++
      try {
        period.text = await fetchSuggestion(handle, abort.signal)
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[chat] cannot read the suggested reply:', e)
      }
      next()
    }
    next()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [handle, since])

  return found !== null && found.since === idleSince ? found.text : null
}
