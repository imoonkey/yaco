import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type TouchEvent, type WheelEvent } from 'react'
import { holdPlaces, type PlacedRow } from './sessionGroups'

/** The click of a touch comes after the finger has left. */
const TOUCH_RELEASE_MS = 350
/** A pointer that rests aims at nothing: the user reads or types elsewhere. */
const REST_MS = 3000
const TOUCH_ENDS = ['touchend', 'touchcancel']

/**
 * Keep the places of the rows while a pointer moves or a finger is on the list, so that a click
 * lands on the session that the user aimed at. `settle` shows a change at once that the user
 * made in the list, and so does a change of `searchText`.
 */
export function useHeldRows(fresh: PlacedRow[], searchText: string) {
  const [held, setHeld] = useState<{ searchText: string; rows: PlacedRow[] } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** The nodes in the list that a finger is on. */
  const touched = useRef(new Set<EventTarget>())
  useEffect(() => () => clearTimeout(timer.current), [])

  const settled = !held || held.searchText !== searchText || held.rows.length === 0
  const rows = settled ? fresh : holdPlaces(held.rows, fresh)
  // A new row keeps the place that it got, and a settled change is the new layout.
  const changed = held && (rows.length !== held.rows.length || rows.some((row, i) => row.session.name !== held.rows[i].session.name))
  if (held && (changed || held.searchText !== searchText)) setHeld({ searchText, rows })

  const hold = useCallback(() => {
    clearTimeout(timer.current)
    setHeld(current => current ?? { searchText, rows: fresh })
  }, [searchText, fresh])
  const release = useCallback(() => {
    clearTimeout(timer.current)
    setHeld(null)
  }, [])
  const settle = useCallback(() => setHeld(current => current && { ...current, rows: [] }), [])

  const holdForMouse = useCallback((event: PointerEvent | WheelEvent) => {
    if ('pointerType' in event && event.pointerType === 'touch') return
    hold()
    if (touched.current.size === 0) timer.current = setTimeout(release, REST_MS)
  }, [hold, release])

  // A list that goes away gets no leave event.
  const ref = useCallback(() => release, [release])
  // A scroll ends the pointer of a touch while the finger is still down, so a touch has its own events.
  const holdProps = useMemo(() => ({
    ref,
    onPointerEnter: holdForMouse,
    onPointerMove: holdForMouse,
    onWheel: holdForMouse,
    onPointerLeave: (event: PointerEvent) => { if (event.pointerType !== 'touch') release() },
    onTouchStart: ({ target }: TouchEvent) => {
      hold()
      if (touched.current.has(target)) return
      touched.current.add(target)
      // The end of a touch goes to the node where it began, also when its row is gone by then.
      const end = (event: Event) => {
        if ((event as globalThis.TouchEvent).targetTouches.length > 0) return
        for (const type of TOUCH_ENDS) target.removeEventListener(type, end)
        touched.current.delete(target)
        if (touched.current.size > 0) return
        clearTimeout(timer.current)
        timer.current = setTimeout(release, TOUCH_RELEASE_MS)
      }
      for (const type of TOUCH_ENDS) target.addEventListener(type, end)
    },
  }), [ref, hold, holdForMouse, release])

  return { rows, holdProps, settle }
}
