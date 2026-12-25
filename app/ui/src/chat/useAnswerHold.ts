import { useLayoutEffect, useRef, type RefObject } from 'react'
import { LINE } from './promptNav'
import { LIVE_ANSWER } from './transcript'
import { lastAnswerIn } from './usePromptNav'

const LONG_PART = 0.75

/** The list follows the end until the start of the last answer reaches the top of the view: then it
 * stops there, so that the user can read from the start. Null `hold`: it does not follow, or never stops. */
export function useAnswerHold(scrollerRef: RefObject<HTMLElement | null>, hold: (() => void) | null): RefObject<number | null> {
  /** Where the list stopped. It can be near the end, but the user did not scroll there. */
  const stoppedAt = useRef<number | null>(null)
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
    if ((!isOther && !hasGrownOut) || answer.height < scroller.clientHeight * LONG_PART) return
    hold()
    scroller.scrollTop += answer.top - LINE
    stoppedAt.current = scroller.scrollTop
  })
  return stoppedAt
}
