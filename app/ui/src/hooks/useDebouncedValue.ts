import { useEffect, useRef, useState } from 'react'

// Nothing during a burst of typing, so a large preview renders only in a pause. A new `resetKey`
// (another file) is taken at once.
export function useDebouncedValue<T>(value: T, ms: number, resetKey?: unknown): T {
  const [debounced, setDebounced] = useState(value)
  const keyRef = useRef(resetKey)

  useEffect(() => {
    if (keyRef.current !== resetKey) {
      keyRef.current = resetKey
      setDebounced(value)
      return
    }
    const timer = window.setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms, resetKey])

  return debounced
}
