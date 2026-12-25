import { useEffect, useRef } from 'react'
import { coalesce } from '../lib/refresh'

/** Loads for `key`, and again at each change of `signal` or `data`. A change during a load asks for
 * one more after it: none drops an answer on its way, however long git needs. `isCurrent` is false
 * after a change of the key, and for an answer that came too late. */
export function useSteadyLoad(
  key: string | null, load: (isCurrent: () => boolean) => Promise<void>, data: unknown, signal?: number,
): void {
  const latestLoad = useRef(load)
  useEffect(() => { latestLoad.current = load })
  const ask = useRef<(() => Promise<void>) | null>(null)

  useEffect(() => {
    if (key === null) return
    let open = true
    ask.current = coalesce(async limit => { if (open) await latestLoad.current(() => open && !limit.aborted) })
    return () => {
      open = false
      ask.current = null
    }
  }, [key])

  useEffect(() => { void ask.current?.() }, [key, data, signal])
}
