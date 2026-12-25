import { useEffect, useState } from 'react'

const ARM_MS = 600

/** A row that goes moves the next one under the finger, so each change of the list starts the
 * time again. */
export function useArmed(rows: string): boolean {
  const [armedFor, setArmedFor] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setArmedFor(rows), ARM_MS)
    return () => {
      clearTimeout(timer)
      setArmedFor(null) // The same list can come back at once.
    }
  }, [rows])
  return armedFor === rows
}
