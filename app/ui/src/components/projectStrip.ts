import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export const STRIP_ROWS = 3
export const STRIP_GAP = 6
/** Fixed, so that a new number in the control moves no pill. */
export const STRIP_TOGGLE_WIDTH = 56

function fits(widths: number[], room: number): boolean {
  let rows = 1
  let x = 0
  for (const width of widths) {
    if (x > 0 && x + width > room) {
      rows += 1
      x = 0
    }
    x += width + STRIP_GAP
  }
  return rows <= STRIP_ROWS
}

/** The pills of the closed strip, by index. The open project takes the last place when it is not
 *  one of the first. */
export function closedPills(widths: number[], active: number, room: number): Set<number> {
  const all = widths.map((_, i) => i)
  if (fits(widths, room)) return new Set(all)
  for (let first = widths.length - 1; first > 0; first--) {
    const shown = active >= first ? [...all.slice(0, first), active] : all.slice(0, first)
    if (fits([...shown.map(i => widths[i]!), STRIP_TOGGLE_WIDTH], room)) return new Set(shown)
  }
  return new Set([Math.max(active, 0)])
}

type Sizes = { room: number; pills: number[] }

const same = (a: Sizes | null, b: Sizes) =>
  a !== null && a.room === b.room && a.pills.length === b.pills.length && a.pills.every((width, i) => width === b.pills[i])

/** Measures before each paint, so the strip never shows a wrong split. `items` are the pills, in
 *  the order of `[data-pill]`. */
export function useStripSizes(enabled: boolean, items: readonly unknown[]) {
  const stripRef = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState<Sizes | null>(null)
  useLayoutEffect(() => {
    if (!enabled) return
    const room = stripRef.current!.querySelector('[data-room]')!
    const pills = [...stripRef.current!.querySelectorAll('[data-pill]')]
    const width = (el: Element) => el.getBoundingClientRect().width
    const measure = () => {
      const next = { room: Math.floor(width(room)), pills: pills.map(pill => Math.ceil(width(pill))) }
      setSizes(prev => (same(prev, next) ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(() => flushSync(measure))
    for (const el of [room, ...pills]) observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, items])
  return { stripRef, sizes }
}
