import { useEffect, useRef, useState } from 'react'

// A new `resetKey` (another file) is taken at once, or its path shows the text of the last file.
export function useThrottledValue<T>(value: T, ms: number, resetKey?: unknown): T {
  const [throttled, setThrottled] = useState(value)
  const lastRunRef = useRef(0)
  const timerRef = useRef(0)
  const keyRef = useRef(resetKey)

  useEffect(() => {
    if (keyRef.current !== resetKey) {
      keyRef.current = resetKey
      clearTimeout(timerRef.current)
      lastRunRef.current = Date.now()
      setThrottled(value)
      return
    }
    const elapsed = Date.now() - lastRunRef.current
    const commit = () => {
      lastRunRef.current = Date.now()
      setThrottled(value)
    }
    if (elapsed >= ms) {
      commit()
    } else {
      clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(commit, ms - elapsed)
    }
    return () => clearTimeout(timerRef.current)
  }, [value, ms, resetKey])

  return throttled
}
