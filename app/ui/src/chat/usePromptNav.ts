// Goes from prompt to prompt in the list. It scrolls only for a tap: at once, or when the
// older page that the tap waits for is there.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { around, landingShift, type PromptPlace } from './promptNav'
import type { ChatItem } from './transcript'

export interface PromptNavOptions {
  scrollerRef: RefObject<HTMLDivElement | null>
  /** What the list draws. */
  items: ChatItem[]
  hasOlder: boolean
  /** Draw the list with all that is loaded, now, and hold its end. All rows from `key` on
   *  must have their real height. */
  freezeAt: (key: string) => void
  /** Much of the log is wanted while this holds. Must be stable. */
  onWantAll: (want: boolean) => void
}

function placesIn(scroller: HTMLElement): PromptPlace[] {
  const { top } = scroller.getBoundingClientRect()
  return [...scroller.querySelectorAll<HTMLElement>('[data-prompt]')]
    .map(row => ({ key: row.dataset.prompt!, top: row.getBoundingClientRect().top - top }))
}

export function usePromptNav({ scrollerRef, items, hasOlder, freezeAt, onWantAll }: PromptNavOptions) {
  const [listOpen, setListOpen] = useState(false)
  /** A tap on "previous" waits for an older prompt. */
  const [waiting, setWaiting] = useState(false)
  const [current, setCurrent] = useState<string | null>(null)
  const [hasPrevious, setHasPrevious] = useState(false)
  const landed = useRef<{ key: string; scrollTop: number } | null>(null)
  const frame = useRef(0)

  /** The prompt of the last jump, as long as nobody has scrolled since. */
  const landedKey = useCallback(
    () => (landed.current?.scrollTop === scrollerRef.current!.scrollTop ? landed.current.key : null), [scrollerRef],
  )
  const look = useCallback(() => around(placesIn(scrollerRef.current!), landedKey()), [scrollerRef, landedKey])
  /** Once for each frame. It only reads. */
  const track = useCallback(() => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      const found = look()
      setCurrent(found.current ?? null)
      setHasPrevious(found.previous !== undefined)
    })
  }, [look])
  useEffect(() => {
    track()
    return () => cancelAnimationFrame(frame.current)
  }, [items, track])

  const jumpTo = (key: string) => {
    setListOpen(false)
    setWaiting(false)
    freezeAt(key)
    const scroller = scrollerRef.current!
    const row = scroller.querySelector<HTMLElement>(`[data-prompt="${key}"]`)
    if (!row) return // The branch was left since.
    const { top, height } = scroller.getBoundingClientRect()
    const answer = row.nextElementSibling?.matches('.chat-block') ? row.nextElementSibling.getBoundingClientRect().top - top : null
    scroller.scrollTop += landingShift(row.getBoundingClientRect().top - top, answer, height)
    landed.current = { key, scrollTop: scroller.scrollTop }
    row.querySelector('.chat-bubble')?.animate?.([{ boxShadow: '0 0 0 2px var(--sol-blue)' }, { boxShadow: '0 0 0 2px transparent' }], 1200)
    track()
  }

  const goPrevious = () => {
    const { previous } = look()
    if (previous !== undefined) jumpTo(previous)
    else if (hasOlder) setWaiting(true)
  }

  const resume = useRef(goPrevious)
  useEffect(() => { resume.current = goPrevious })
  useEffect(() => {
    if (!waiting) return
    // In a frame of its own: a jump draws the list, which an effect must not do.
    const next = requestAnimationFrame(() => (hasOlder || look().previous !== undefined ? resume.current() : setWaiting(false)))
    return () => cancelAnimationFrame(next)
  }, [waiting, items, hasOlder, look])

  const wantAll = hasOlder && (listOpen || waiting)
  useEffect(() => {
    if (!wantAll) return
    onWantAll(true)
    return () => onWantAll(false)
  }, [wantAll, onWantAll])

  /** The view is at the live end again. When it was there already, no scroll event says so. */
  const reset = () => {
    landed.current = null
    setWaiting(false)
    track()
  }

  return {
    reset, listOpen, setListOpen, waiting, current, jumpTo, goPrevious,
    canGoPrevious: hasPrevious || hasOlder,
    /** The next prompt that is drawn, if there is one. */
    findNext: () => look().next,
    /** For each scroll event. True when the event is that of a jump. */
    onScroll: (): boolean => {
      if (landedKey() !== null) return true
      landed.current = null
      if (waiting) setWaiting(false) // The user reads on.
      track()
      return false
    },
  }
}
