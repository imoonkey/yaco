import { useEffect, useState } from 'react'

// Nothing during a burst of typing, so a large preview renders only in a pause. A new `resetKey`
// (another file) is taken at once.
export function useDebouncedValue<T>(value: T, ms: number, resetKey?: unknown): T {
  const [debounced, setDebounced] = useState({ value, resetKey })
  if (debounced.resetKey !== resetKey) setDebounced({ value, resetKey })

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(now => (now.value === value ? now : { value, resetKey })), ms)
    return () => clearTimeout(timer)
  }, [value, ms, resetKey])

  return debounced.resetKey === resetKey ? debounced.value : value
}
