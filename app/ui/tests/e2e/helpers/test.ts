import { test as base } from '@playwright/test'

export * from '@playwright/test'

/** The start of the name of each fixture folder. The process is the worker, so a page can tell the
 * projects of its own test from those of the tests beside it. */
export const fixturePrefix = (kind: string, worker = process.pid) => `yaco-e2e-${kind}-${worker}-`

/** All tests of a run use one server. A row of another test moves what is below it, and a notice of
 * another test covers it, in the moment of a tap. */
function hideOtherTests(pid: number): void {
  interface Item { subject: { project: string; sessions?: { project: string }[] } }
  type Feed = Partial<Record<'needsYou' | 'ready' | 'recent', Item[]>>
  const LISTS = ['needsYou', 'ready', 'recent'] as const
  const { fetch, WebSocket } = window
  const isOwn = ({ path }: { path: string }) => (path.match(/yaco-e2e-[a-z]+-(\d+)-/)?.[1] ?? String(pid)) === String(pid)
  /** By the name of a project: is it of this test. */
  const known = new Map<string, boolean>()
  const learn = (projects: { name: string; path: string }[]) => projects.forEach(project => known.set(project.name, isOwn(project)))
  const namesOf = ({ subject }: Item) => subject.sessions?.map(({ project }) => project) ?? [subject.project]

  async function ownItems(feed: Feed): Promise<Feed> {
    const names = LISTS.flatMap(list => feed[list] ?? []).flatMap(namesOf)
    if (names.some(name => !known.has(name))) await fetch('/api/projects', { signal: AbortSignal.timeout(2000) }).then(async answer => learn(await answer.json())).catch(() => {})
    const own = (items?: Item[]) => items?.filter(item => namesOf(item).some(name => known.get(name) !== false))
    return { ...feed, ...Object.fromEntries(LISTS.map(list => [list, own(feed[list])])) }
  }

  window.fetch = async (input, init) => {
    const response = await fetch(input, init)
    const { pathname } = new URL(response.url, location.href)
    if (!response.ok || init?.method === 'POST' || !['/api/projects', '/api/attention/feed'].includes(pathname)) return response
    const answer = await response.json()
    if (pathname === '/api/projects') learn(answer)
    return new Response(JSON.stringify(pathname === '/api/projects' ? answer.filter(isOwn) : await ownItems(answer)), response)
  }

  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      if (!String(url).endsWith('/ws/notifications')) return
      let before = Promise.resolve()
      this.addEventListener('message', (message: MessageEvent<string>) => {
        if (!message.isTrusted) return
        message.stopImmediatePropagation()
        before = before.then(async () => {
          const { event, data } = JSON.parse(message.data) as { event: string; data: string }
          const own = event === 'attention' ? JSON.stringify({ event, data: JSON.stringify(await ownItems(JSON.parse(data))) }) : message.data
          this.dispatchEvent(new MessageEvent('message', { data: own }))
        }).catch(error => console.error('a message was lost in helpers/test.ts:', error))
      })
    }
  }
}

export const test = base.extend<object, { ownPages: void }>({
  // All contexts of a worker, also those that a spec opens itself.
  ownPages: [async ({ browser }, use) => {
    const { newContext } = browser
    browser.newContext = async (options) => {
      const context = await newContext.call(browser, options)
      await context.addInitScript(hideOtherTests, process.pid)
      return context
    }
    await use()
  }, { scope: 'worker', auto: true }],
})
