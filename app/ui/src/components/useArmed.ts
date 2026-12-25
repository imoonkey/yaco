import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const ARM_MS = 600

/** A row that goes moves the next one under the finger. Each change of `rows` that
 * moves the element starts the time again. */
export function useArmed(ref: RefObject<HTMLElement | null>, rows: string): boolean {
  const [armed, setArmed] = useState(false)
  const top = useRef<number | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => {
    const now = ref.current!.getBoundingClientRect().top
    if (now === top.current) return
    top.current = now
    setArmed(false)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setArmed(true), ARM_MS)
  }, [ref, rows])
  useLayoutEffect(() => () => {
    clearTimeout(timer.current)
    top.current = null
  }, [])
  return armed
}
