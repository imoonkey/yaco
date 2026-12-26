import { test as base } from '@playwright/test'

export * from '@playwright/test'

/** The start of the name of each fixture folder. The process is the worker, so a page can tell the
 * projects of its own test from those of the tests beside it. */
export const fixturePrefix = (kind: string, worker = process.pid) => `yaco-e2e-${kind}-${worker}-`

/** Every test of a run adds projects to one server. When the list of a page changes with those of other
 * tests, its rows move below a tap. */
function hideProjectsOfOthers(pid: number): void {
  const { fetch } = window
  window.fetch = async (input, init) => {
    const response = await fetch(input, init)
    if (!response.ok || new URL(response.url, location.href).pathname !== '/api/projects' || init?.method === 'POST') return response
    const projects = await response.json() as { path: string }[]
    const own = projects.filter(({ path }) => (path.match(/yaco-e2e-[a-z]+-(\d+)-/)?.[1] ?? String(pid)) === String(pid))
    return new Response(JSON.stringify(own), response)
  }
}

export const test = base.extend<object, { ownProjects: void }>({
  // All contexts of a worker, also those that a spec opens itself.
  ownProjects: [async ({ browser }, use) => {
    const { newContext } = browser
    browser.newContext = async (options) => {
      const context = await newContext.call(browser, options)
      await context.addInitScript(hideProjectsOfOthers, process.pid)
      return context
    }
    await use()
  }, { scope: 'worker', auto: true }],
})
