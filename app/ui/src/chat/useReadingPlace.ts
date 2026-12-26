// The place is a block and not a distance from the end: the rows below it can have other heights
// when they are drawn again.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { chatOwner, getChatSession, updateChatSession, type ReadingPlace } from './sessionStore'
import { LIVE_ANSWER, spanAround, toBlocks, visibleItems, type FrozenTail, type Transcript } from './transcript'
import { foldTurns, loggedPlace } from './turnFold'
import { rowOf } from './usePromptNav'

const SCROLL_REST_MS = 100

/** `height` is that of the list on the screen: when the chat goes, its header can go first,
 *  and the list then grows at its top. */
function blockAtTop(scroller: HTMLElement, height: number): Pick<ReadingPlace, 'key' | 'top'> | null {
  const top = scroller.getBoundingClientRect().bottom - height
  // Not the line of a turn: it stands above the answer, but is the last one in the log.
  for (const block of scroller.querySelectorAll<HTMLElement>('[data-block]:not([data-turn-end]), [data-copyable]:not([data-block])')) {
    const box = block.getBoundingClientRect()
    if (box.bottom > top) return { key: block.dataset.block ?? LIVE_ANSWER, top: box.top - top }
  }
  return null
}

export function useReadingPlace(handle: string, page: Transcript, scrollerRef: RefObject<HTMLElement | null>, onLaidOut: RefObject<() => void>, putAtRef: RefObject<number | null>): {
  place: ReadingPlace | null
  leaveAt: (frozen: FrozenTail | null, openRows: ReadonlySet<string>) => void
} {
  const { epoch, items, start } = page
  const [place] = useState(() => {
    const left = getChatSession(handle).place
    if (!left || left.epoch !== epoch) return null
    const logged = left.key === LIVE_ANSWER ? loggedPlace(page, left.frozen.end, left.openRows, left.frozen.working ?? new Set()) : null
    if (left.key === LIVE_ANSWER && !logged) return left
    const kept = logged ? { ...left, ...logged, frozen: { ...left.frozen, end: logged.end, sent: [], preview: null } } : left
    const span = spanAround(foldTurns(toBlocks(visibleItems(items, kept.frozen.end), items), kept.frozen.working ?? new Set(), start > 0), kept.key)
    // Null when the page does not reach back to the place.
    return span && { ...kept, frozen: { ...kept.frozen, span, laidFrom: Number.parseInt(kept.key, 10) } }
  })
  const shown = useRef<Pick<ReadingPlace, 'openRows'> & { frozen: FrozenTail | null }>({ frozen: null, openRows: new Set() })
  const reading = useRef<Pick<ReadingPlace, 'key' | 'top'> | null>(place)
  const leaveAt = useCallback((frozen: FrozenTail | null, openRows: ReadonlySet<string>) => {
    shown.current = { frozen, openRows }
    if (frozen || !reading.current) return
    reading.current = null
    updateChatSession(handle, () => ({ place: null }))
  }, [handle])

  useLayoutEffect(() => {
    const owner = chatOwner(handle)
    const scroller = scrollerRef.current!
    const goBack = () => {
      const at = reading.current
      const block = at && rowOf(scroller, at.key)
      if (!block) return
      scroller.scrollTop += block.getBoundingClientRect().top - scroller.getBoundingClientRect().top - at.top
      putAtRef.current = scroller.scrollTop
    }
    goBack()
    let restored: number | null = scroller.scrollTop
    let { width, height } = scroller.getBoundingClientRect()
    const save = () => {
      // A pane that is not shown has no block at its top. The place of the last rest stays.
      if (scroller.getBoundingClientRect().width === 0) return
      const { frozen, openRows } = shown.current
      const at = frozen && blockAtTop(scroller, height)
      reading.current = at
      updateChatSession(owner.name, () => ({ place: at && { epoch, frozen, openRows, ...at } }))
    }
    // Not only at the end: a split builds the pane again, and the new list reads the place before
    // this one goes.
    let rest: ReturnType<typeof setTimeout> | undefined
    const onScroll = () => {
      clearTimeout(rest)
      rest = setTimeout(save, SCROLL_REST_MS)
    }
    let frame = 0
    const observer = new ResizeObserver(() => {
      const box = scroller.getBoundingClientRect()
      if (box.width === 0) return
      // Again before the first paint: the composer fits its draft after this effect, and the list gets
      // lower. That alone does not change `scrollTop`; a jump to the end does.
      if (scroller.scrollTop === restored) goBack()
      restored = null
      const isOtherWidth = box.width !== width || height === 0
      ;({ width, height } = box)
      if (!isOtherWidth) return
      // The rows below have other heights, and the scroller holds the bottom. Again in the next
      // frame: a row that comes into view gets its real height only then.
      goBack()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        goBack()
        onLaidOut.current()
      })
    })
    observer.observe(scroller)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    // A page that the system ends runs no cleanup, and on a phone it can get no `pagehide`.
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', save)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      clearTimeout(rest)
      scroller.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', save)
      save()
    }
  }, [handle, epoch, place, scrollerRef, onLaidOut, putAtRef])

  return { place, leaveAt }
}
