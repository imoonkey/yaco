// What subagents that work do now. Each look costs the server a read of the end of their
// logs: look only while their rows are on the screen.
import { useEffect, useState, type RefObject } from 'react'
import { fetchSubagentSteps } from '../hooks/useApi'
import { useDocumentVisible } from './useChatTranscript'

const POLL_MS = 2000
/** The limit of the server. */
const MAX_AGENTS = 50
const NONE: Record<string, string> = {}

function useOnScreen(element: RefObject<HTMLElement | null>, wanted: boolean): boolean {
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    if (!wanted) return
    const observer = new IntersectionObserver(entries => setOnScreen(entries.at(-1)!.isIntersecting))
    observer.observe(element.current!)
    return () => {
      observer.disconnect()
      setOnScreen(false)
    }
  }, [element, wanted])
  return onScreen
}

/** By the id of the subagent. */
export function useSubagentSteps(handle: string, ids: string[], element: RefObject<HTMLElement | null>): Record<string, string> {
  const [steps, setSteps] = useState(NONE)
  const onScreen = useOnScreen(element, ids.length > 0)
  const active = useDocumentVisible() && onScreen
  const wanted = ids.slice(0, MAX_AGENTS).join(' ')

  useEffect(() => {
    if (!active || wanted === '') return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const next = await fetchSubagentSteps(handle, wanted.split(' '), abort.signal)
        if (!abort.signal.aborted) setSteps(next)
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[chat] cannot read the steps of the subagents:', e)
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [handle, active, wanted])

  return steps
}
