import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { around, landingShift, type Prompt, type PromptPlace } from './promptNav'
import { offsetOf } from './transcript'

export interface PromptNavOptions {
  scrollerRef: RefObject<HTMLDivElement | null>
  /** All that are loaded, oldest first. */
  prompts: Prompt[]
  drawn: object
  hasOlder: boolean
  /** Draw the rows around `key`, now, and hold the end of the list. All rows from `key` on must have their real
   * height. */
  freezeAt: (key: string, opensTurn: boolean) => void
  /** Must be stable. */
  onWantAll: (want: boolean) => void
}

/** A prompt that is not drawn is above or below all that is. */
function placesIn(scroller: HTMLElement, prompts: Prompt[]): PromptPlace[] {
  const { top } = scroller.getBoundingClientRect()
  const rows = new Map([...scroller.querySelectorAll<HTMLElement>('[data-prompt]')]
    .map(row => [row.dataset.prompt!, row.getBoundingClientRect().top - top]))
  const first = Number.parseInt(scroller.querySelector<HTMLElement>('[data-block]')?.dataset.block ?? '0', 10)
  return prompts.map(prompt => ({ key: prompt.key, top: rows.get(prompt.key) ?? (offsetOf(prompt) < first ? -Infinity : Infinity) }))
}

export function usePromptNav({ scrollerRef, prompts, drawn, hasOlder, freezeAt, onWantAll }: PromptNavOptions) {
  const [listOpen, setListOpen] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [current, setCurrent] = useState<string | null>(null)
  const [hasPrevious, setHasPrevious] = useState(false)
  const landed = useRef<{ key: string; scrollTop: number } | null>(null)
  const frame = useRef(0)

  /** The prompt of the last jump, as long as nobody has scrolled since. */
  const landedKey = useCallback(
    () => (landed.current?.scrollTop === scrollerRef.current!.scrollTop ? landed.current.key : null), [scrollerRef],
  )
  const look = useCallback(() => around(placesIn(scrollerRef.current!, prompts), landedKey()), [scrollerRef, prompts, landedKey])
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
  }, [drawn, track])

  const jumpTo = (key: string, opensTurn = false) => {
    setListOpen(false)
    setWaiting(false)
    freezeAt(key, opensTurn)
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
  }, [waiting, drawn, hasOlder, look])

  const wantAll = hasOlder && (listOpen || waiting)
  useEffect(() => {
    if (!wantAll) return
    onWantAll(true)
    return () => onWantAll(false)
  }, [wantAll, onWantAll])

  /** When the view was at the live end already, no scroll event says so. */
  const reset = () => {
    landed.current = null
    setWaiting(false)
    track()
  }

  return {
    reset, listOpen, setListOpen, waiting, current, jumpTo, goPrevious,
    canGoPrevious: hasPrevious || hasOlder,
    findNext: () => look().next,
    /** True when the event is that of a jump. */
    onScroll: (): boolean => {
      if (landedKey() !== null) return true
      landed.current = null
      if (waiting) setWaiting(false)
      track()
      return false
    },
  }
}
