// Shift+Tab in the terminal is in no log until the next prompt. Each look costs the server a
// process, so there is one when the user can come from the terminal, and one for each status.
import { useEffect, useRef, useState } from 'react'
import { fetchMode } from '../hooks/useApi'
import type { SessionContext } from './transcript'

type Mode = SessionContext['mode']

export function useMode(handle: string, logged: Mode, status: string, visible: boolean): Mode {
  const [seen, setSeen] = useState<{ mode: Mode; logged: string | undefined } | null>(null)
  const inLog = logged?.text
  const newest = useRef(inLog)
  useEffect(() => { newest.current = inLog })
  useEffect(() => {
    if (!visible) return
    const request = new AbortController()
    const look = () => {
      const logged = newest.current // A mode that the log brings after this is newer.
      void fetchMode(handle, request.signal).then(
        mode => { if (!request.signal.aborted) setSeen(mode === undefined ? null : { mode, logged }) },
        e => { if (!request.signal.aborted) console.warn('[chat] cannot read the mode:', e) },
      )
    }
    look()
    window.addEventListener('focus', look)
    return () => {
      request.abort()
      window.removeEventListener('focus', look)
    }
  }, [handle, status, visible])
  return seen && seen.logged === inLog ? seen.mode : logged
}
