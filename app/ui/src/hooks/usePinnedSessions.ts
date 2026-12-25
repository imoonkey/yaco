import { useState, useEffect, useRef, useCallback } from 'react'
import { addSSEListener, useSSERefresh } from './useSSE'
import { assertOk } from '../lib/apiError'
import { keepEqual } from '../lib/refresh'
import { toastFailure, write } from '../lib/write'
import { lastAnswers } from '../lib/lastAnswers'

const SAVE_DEBOUNCE_MS = 400
const NONE: string[] = []
const keptPins = lastAnswers<string[]>(40)

async function fetchPinned(project: string, signal: AbortSignal): Promise<string[]> {
  const res = await fetch(`/api/ui-state/pinned-sessions?project=${encodeURIComponent(project)}`, { signal })
  await assertOk(res)
  const data = await res.json()
  return Array.isArray(data) ? data.filter((s): s is string => typeof s === 'string') : []
}

async function putPinned(project: string, sessions: string[]): Promise<void> {
  await write('PUT', `/api/ui-state/pinned-sessions?project=${encodeURIComponent(project)}`, { sessions })
}

export function usePinnedSessions(project: string): {
  pinnedSessions: string[]
  setPinnedSessions: (next: string[] | ((prev: string[]) => string[])) => void
} {
  const [pinnedSessions, setLocal] = useState<string[]>(() => keptPins.get(project) ?? NONE)
  const stateRef = useRef(pinnedSessions)
  useEffect(() => { stateRef.current = pinnedSessions })

  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pendingSave = useRef<string[] | null>(null)
  // An answer from before a change here, or during its PUT, must not replace that change.
  const mutationVersion = useRef(0)
  const inFlightPuts = useRef(0)

  const hasPendingWrite = useCallback(() => (
    pendingSave.current != null || inFlightPuts.current > 0
  ), [])

  const latestRead = useRef<AbortController | null>(null)
  const refetch = useCallback(() => {
    latestRead.current?.abort()
    if (!project) { setLocal([]); return }
    const { signal } = latestRead.current = new AbortController()
    const versionAtStart = mutationVersion.current
    fetchPinned(project, signal)
      .then(list => {
        if (signal.aborted) return
        if (mutationVersion.current !== versionAtStart) return
        if (hasPendingWrite()) return
        keptPins.set(project, list)
        setLocal(prev => keepEqual(prev, list))
      })
      .catch(err => {
        if (signal.aborted) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        console.warn('[usePinnedSessions] fetch failed:', err)
      })
  }, [project, hasPendingWrite])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refetch()
    return () => latestRead.current?.abort()
  }, [refetch])

  useEffect(() => addSSEListener('ui-state:changed', refetch), [refetch])
  // The signal has no payload and is not sent again: read also at each `open` of the stream.
  useSSERefresh('ui-state:changed', refetch)

  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refetch() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [refetch])

  const refetchRef = useRef(refetch)
  useEffect(() => { refetchRef.current = refetch })
  const flushSave = useCallback(() => {
    const next = pendingSave.current
    pendingSave.current = null
    if (next == null || !project) return
    inFlightPuts.current += 1
    putPinned(project, next)
      .finally(() => { inFlightPuts.current -= 1 })
      .catch(err => {
        toastFailure('save the pins', err)
        refetchRef.current()
      })
  }, [project])

  const setPinnedSessions = useCallback((next: string[] | ((prev: string[]) => string[])) => {
    const resolved = typeof next === 'function' ? (next as (prev: string[]) => string[])(stateRef.current) : next
    if (resolved === stateRef.current) return
    mutationVersion.current += 1
    setLocal(resolved)
    if (!project) return
    keptPins.set(project, resolved)
    pendingSave.current = resolved
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS)
  }, [project, flushSave])

  useEffect(() => () => {
    clearTimeout(saveTimer.current)
    flushSave()
  }, [flushSave])

  return { pinnedSessions, setPinnedSessions }
}
