import { useLayoutEffect, useRef, type RefObject } from 'react'
import { LINE } from './promptNav'
import { LIVE_ANSWER } from './transcript'
import { lastAnswerIn } from './usePromptNav'

const LONG_PART = 0.75

/** The list follows the end until the start of the last answer reaches the top of the view: then it
 * stops there, so that the user can read from the start. Null `hold`: it does not follow, or never stops.
 * `cameAway`: with no turn at work, only at one of these. */
export function useAnswerHold(scrollerRef: RefObject<HTMLElement | null>, putAtRef: RefObject<number | null>, turnOpen: boolean, cameAway: ReadonlySet<string>, hold: (() => void) | null): void {
  const before = useRef<{ key: string | null; top: number; height: number } | null>(null)
  // After each render: that is when the text grows.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current!
    const last = before.current
    if (!hold || scroller.clientHeight === 0) {
      before.current = null
      return
    }
    const answer = lastAnswerIn(scroller) ?? { key: null, top: Infinity, height: 0 }
    before.current = answer
    // The log takes over the text that was live: that is no new answer.
    const isOther = last !== null && answer.key !== last.key && last.key !== LIVE_ANSWER
    if (last === null || answer.top >= LINE) return
    // Other rows can push a text out of the view too.
    const hasGrownOut = last.top >= LINE && answer.height > last.height
    const comes = turnOpen ? isOther || hasGrownOut : isOther && answer.key !== null && cameAway.has(answer.key)
    if (!comes || answer.height < scroller.clientHeight * LONG_PART) return
    hold()
    scroller.scrollTop += answer.top - LINE
    putAtRef.current = scroller.scrollTop
  })
}
