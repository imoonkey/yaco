import { ignoreStaleBuild } from './staleBuild'

/** Wait this long after the load event, so that the first page has the network for itself. */
const DELAY_MS = 2000

const whenIdle = (run: () => void) => {
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 10_000 })
  else setTimeout(run, 0) // Safari
}

/** Load parts of the app one after the other when the loaded page is idle, so that they are
 *  there at their first use, also after a deploy that removes their files. */
export function loadAhead(parts: (() => Promise<unknown>)[]): void {
  const next = ([load, ...rest]: typeof parts) => {
    if (!load) return
    whenIdle(() => {
      void ignoreStaleBuild(load)
        .catch(e => console.warn('[load] a part did not load ahead:', e)) // Its first use tries again.
        .then(() => next(rest))
    })
  }
  const start = () => setTimeout(next, DELAY_MS, parts)
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}
