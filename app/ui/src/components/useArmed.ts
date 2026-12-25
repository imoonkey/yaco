import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const ARM_MS = 600

/** A row that goes moves the next one under the finger, so each move of the element in the window
 * starts the time again, but not a scroll of the user. */
export function useArmed(ref: RefObject<HTMLElement | null>): boolean {
  const [armed, setArmed] = useState(false)
  const top = useRef<number | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // After each render: a row above can also get higher, or the browser moves the end of the list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const now = ref.current!.getBoundingClientRect().top
    if (now === top.current) return
    top.current = now
    setArmed(false)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setArmed(true), ARM_MS)
  })
  // Its cleanup must come before the element goes: a shorter list makes the browser scroll at once.
  useLayoutEffect(() => {
    const follow = () => { top.current = ref.current!.getBoundingClientRect().top }
    window.addEventListener('scroll', follow, { capture: true, passive: true })
    return () => {
      window.removeEventListener('scroll', follow, { capture: true })
      clearTimeout(timer.current)
      top.current = null
    }
  }, [ref])
  return armed
}
