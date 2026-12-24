// Where the user reads in a chat that closes and opens again, as each pane switch of a
// phone does. The place is a block and not a distance from the end: the rows below it can
// have other heights when they are drawn again.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { chatOwner, getChatSession, updateChatSession, type ReadingPlace } from './sessionStore'
import type { FrozenTail } from './transcript'

/** `height` is that of the list on the screen: when the chat goes, its header can go first,
 *  and the list then grows at its top. */
function blockAtTop(scroller: HTMLElement, height: number): Pick<ReadingPlace, 'key' | 'top'> | null {
  const top = scroller.getBoundingClientRect().bottom - height
  for (const block of scroller.querySelectorAll<HTMLElement>('[data-block]')) {
    const box = block.getBoundingClientRect()
    if (box.bottom > top) return { key: block.dataset.block!, top: box.top - top }
  }
  return null
}

export function useReadingPlace(handle: string, epoch: number, scrollerRef: RefObject<HTMLElement | null>): {
  /** What the last chat of `handle` left, to start from; null for the end. */
  place: ReadingPlace | null
  /** What the list shows now. Must be told of each change. */
  leaveAt: (frozen: FrozenTail | null, openRows: ReadonlySet<string>) => void
} {
  const [place] = useState(() => {
    const kept = getChatSession(handle).place
    if (!kept || kept.epoch !== epoch) return null
    const from = Number.parseInt(kept.key, 10)
    return { ...kept, frozen: { ...kept.frozen, laidFrom: Math.min(from, kept.frozen.laidFrom ?? Infinity) } }
  })
  const shown = useRef<Pick<ReadingPlace, 'openRows'> & { frozen: FrozenTail | null }>({ frozen: null, openRows: new Set() })
  const leaveAt = useCallback((frozen: FrozenTail | null, openRows: ReadonlySet<string>) => { shown.current = { frozen, openRows } }, [])

  useLayoutEffect(() => {
    const owner = chatOwner(handle)
    const scroller = scrollerRef.current!
    const block = place && scroller.querySelector(`[data-block="${place.key}"]`)
    if (block) scroller.scrollTop += block.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.top
    let height = scroller.getBoundingClientRect().height
    const observer = new ResizeObserver(() => { height = scroller.getBoundingClientRect().height })
    observer.observe(scroller)
    return () => {
      observer.disconnect()
      const { frozen, openRows } = shown.current
      const at = frozen && blockAtTop(scroller, height)
      updateChatSession(owner.name, () => ({ place: at && { epoch, frozen, openRows, ...at } }))
    }
  }, [handle, epoch, place, scrollerRef])

  return { place, leaveAt }
}
