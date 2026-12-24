// A deploy replaces the files of the app, and a page from before it asks for a file that is
// gone when it first needs that file. Then the page loads itself again, which gets the new
// build. What the user typed is in the storage of the browser.

const KEY = 'yaco-stale-build-reload'
/** A second failure this soon is not an old page: the file cannot load at all. */
const RETRY_MS = 10_000

let ignoring = 0
/** Load a part that nobody waits for: a failure does not load the page again. */
export async function ignoreStaleBuild<T>(load: () => Promise<T>): Promise<T> {
  ignoring++
  try { return await load() } finally { ignoring-- }
}

let reloading = false
export const isReloading = (): boolean => reloading

export function reloadOnStaleBuild(reload: () => void = () => location.reload()): void {
  window.addEventListener('vite:preloadError', () => {
    if (ignoring > 0 || reloading || Date.now() - Number(sessionStorage.getItem(KEY)) < RETRY_MS) return
    reloading = true
    sessionStorage.setItem(KEY, String(Date.now()))
    reload()
  })
}
