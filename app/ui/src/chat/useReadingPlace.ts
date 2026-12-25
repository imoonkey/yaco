// The place is a block and not a distance from the end: the rows below it can have other heights
// when they are drawn again.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { chatOwner, getChatSession, updateChatSession, type ReadingPlace } from './sessionStore'
import { spanAround, toBlocks, visibleItems, type FrozenTail, type Transcript } from './transcript'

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

export function useReadingPlace(handle: string, { epoch, items }: Transcript, scrollerRef: RefObject<HTMLElement | null>): {
  place: ReadingPlace | null
  leaveAt: (frozen: FrozenTail | null, openRows: ReadonlySet<string>) => void
} {
  const [place] = useState(() => {
    const kept = getChatSession(handle).place
    if (!kept || kept.epoch !== epoch) return null
    const span = spanAround(toBlocks(visibleItems(items, kept.frozen.end)), kept.key)
    // Null when the page does not reach back to the place.
    return span && { ...kept, frozen: { ...kept.frozen, span, laidFrom: Number.parseInt(kept.key, 10) } }
  })
  const shown = useRef<Pick<ReadingPlace, 'openRows'> & { frozen: FrozenTail | null }>({ frozen: null, openRows: new Set() })
  const leaveAt = useCallback((frozen: FrozenTail | null, openRows: ReadonlySet<string>) => { shown.current = { frozen, openRows } }, [])

  useLayoutEffect(() => {
    const owner = chatOwner(handle)
    const scroller = scrollerRef.current!
    const restore = () => {
      const block = place && scroller.querySelector(`[data-block="${place.key}"]`)
      if (block) scroller.scrollTop += block.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.top
    }
    restore()
    let restored: number | null = scroller.scrollTop
    let height = scroller.getBoundingClientRect().height
    const observer = new ResizeObserver(() => {
      // Again before the first paint: the composer fits its draft after this effect, and the list gets
      // lower. That alone does not change `scrollTop`; a jump to the end does.
      if (scroller.scrollTop === restored) restore()
      restored = null
      height = scroller.getBoundingClientRect().height
    })
    observer.observe(scroller)
    const save = () => {
      const { frozen, openRows } = shown.current
      const at = frozen && blockAtTop(scroller, height)
      updateChatSession(owner.name, () => ({ place: at && { epoch, frozen, openRows, ...at } }))
    }
    // A page that the system ends runs no cleanup, and on a phone it can get no `pagehide`.
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', save)
    return () => {
      observer.disconnect()
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', save)
      save()
    }
  }, [handle, epoch, place, scrollerRef])

  return { place, leaveAt }
}
