import { useState, useEffect, useRef, useCallback } from 'react'
import { addSSEListener, useSSERefresh } from './useSSE'
import { assertOk } from '../lib/apiError'

const SAVE_DEBOUNCE_MS = 400

async function fetchPinned(project: string, signal: AbortSignal): Promise<string[]> {
  const res = await fetch(`/api/ui-state/pinned-sessions?project=${encodeURIComponent(project)}`, { signal })
  await assertOk(res)
  const data = await res.json()
  return Array.isArray(data) ? data.filter((s): s is string => typeof s === 'string') : []
}

async function putPinned(project: string, sessions: string[]): Promise<void> {
  const res = await fetch(`/api/ui-state/pinned-sessions?project=${encodeURIComponent(project)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessions }),
  })
  await assertOk(res)
}

export function usePinnedSessions(project: string): {
  pinnedSessions: string[]
  setPinnedSessions: (next: string[] | ((prev: string[]) => string[])) => void
} {
  const [pinnedSessions, setLocal] = useState<string[]>([])
  const stateRef = useRef<string[]>([])
  useEffect(() => { stateRef.current = pinnedSessions })

  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pendingSave = useRef<string[] | null>(null)
  // Bumped on every local mutation; refetch responses with a stale version
  // (or while a PUT is queued / in flight) are dropped to avoid clobbering
  // optimistic edits that haven't reached the server yet.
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
        // Drop stale snapshots that would clobber an unflushed optimistic edit.
        if (mutationVersion.current !== versionAtStart) return
        if (hasPendingWrite()) return
        setLocal(list)
      })
      .catch(err => {
        if (signal.aborted) return
        if (err instanceof DOMException && err.name === 'AbortError') return
        console.warn('[usePinnedSessions] fetch failed:', err)
      })
  }, [project, hasPendingWrite])

  // Initial load + refetch when project changes
  useEffect(() => {
    // refetch() sets state only after its await — no synchronous cascading render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refetch()
    return () => latestRead.current?.abort()
  }, [refetch])

  useEffect(() => addSSEListener('ui-state:changed', refetch), [refetch])
  // The signal has no payload and is not sent again: read also at each `open` of the stream.
  useSSERefresh('ui-state:changed', refetch)

  // Refetch when tab becomes visible (recover from sleep/wake)
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refetch() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [refetch])

  const flushSave = useCallback(() => {
    const next = pendingSave.current
    pendingSave.current = null
    if (next == null || !project) return
    inFlightPuts.current += 1
    putPinned(project, next)
      .catch(err => {
        console.warn('[usePinnedSessions] save failed:', err)
      })
      .finally(() => {
        inFlightPuts.current = Math.max(0, inFlightPuts.current - 1)
      })
  }, [project])

  const setPinnedSessions = useCallback((next: string[] | ((prev: string[]) => string[])) => {
    const resolved = typeof next === 'function' ? (next as (prev: string[]) => string[])(stateRef.current) : next
    if (resolved === stateRef.current) return
    mutationVersion.current += 1
    setLocal(resolved)
    if (!project) return
    pendingSave.current = resolved
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS)
  }, [project, flushSave])

  // Flush pending save on unmount / project change
  useEffect(() => () => {
    clearTimeout(saveTimer.current)
    flushSave()
  }, [flushSave])

  return { pinnedSessions, setPinnedSessions }
}
