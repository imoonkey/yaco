import { test, expect, type Page, type Route } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// A page that is older than the build on the server: a deploy removed the files that the
// page has not loaded yet.

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')
test.use(DEVICES.phone)

let project: FixtureProject
let session: FakeSession
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  session = new FakeSession(project, 'claude')
  session.write('user', 'Hello agent')
})
test.afterEach(async () => {
  try { session?.dispose() } finally { await project.dispose() }
})

/** The page is never idle, so that no part is there before its first use. */
const loadNothingAhead = (page: Page) => page.addInitScript(() => { window.requestIdleCallback = () => 0 })

/** The answer of the server for a file that it does not have. */
const answerMissing = (route: Route) => route.continue({ url: new URL('/assets/gone.js', route.request().url()).href })

/** How many pages came since. WebKit asks for a missing file two times on one page, so the number of
 * requests for the file says nothing. */
function countDocuments(page: Page): () => number {
  let documents = 0
  page.on('request', request => { if (request.isNavigationRequest()) documents++ })
  return () => documents
}

/** Longer than the time that the page needs to change what it shows. */
const slowDocument = (page: Page) => page.route(url => url.pathname === '/', async route => {
  await new Promise(resolve => setTimeout(resolve, 1000))
  await route.continue()
})

test('the switch to Terminal gets the new build and keeps the draft', async ({ page }) => {
  await loadNothingAhead(page)
  await openChat(page, project, session, 'phone')
  const documents = countDocuments(page)
  await page.route('**/assets/Terminal-*.js', route => (documents() === 0 ? answerMissing(route) : route.continue()))
  await slowDocument(page)
  await page.getByRole('textbox', { name: 'Message' }).fill('my draft')
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.locator('.xterm')).toBeVisible()
  expect(documents()).toBe(1)
  await page.getByRole('button', { name: 'Show chat' }).tap()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('my draft')
})

test('the switch to Tasks gets the new build also while another part loads ahead', async ({ page }) => {
  await page.route('**/assets/Terminal-*.js', () => new Promise(() => {})) // The first one ahead. Never answered.
  const ahead = page.waitForRequest('**/assets/Terminal-*.js')
  await openChat(page, project, session, 'phone')
  await ahead
  const documents = countDocuments(page)
  await page.route('**/assets/TaskScreen-*.js', route => (documents() === 0 ? answerMissing(route) : route.continue()))
  await slowDocument(page)
  await page.getByRole('button', { name: 'Tasks', exact: true }).tap()
  await expect(page.locator('[data-task-screen]')).toBeVisible()
  expect(documents()).toBe(1)
})

test('a file that never loads gives a message and no blank page', async ({ page }) => {
  await loadNothingAhead(page)
  await openChat(page, project, session, 'phone')
  const documents = countDocuments(page)
  await page.route('**/assets/Terminal-*.js', answerMissing)
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.getByRole('alert').getByRole('button', { name: 'Reload' })).toBeVisible()
  await page.waitForTimeout(1500)
  expect(documents()).toBe(1) // And no loop.
})

test.describe('the parts that load ahead', () => {
  const PARTS = ['ChatView', 'DiffTab', 'MarkdownPreview', 'TaskScreen', 'Terminal']
  const partOf = (url: string) => PARTS.find(part => url.includes(`/assets/${part}-`))

  test('are there before the first use', async ({ page }) => {
    const loaded = new Set<string>()
    page.on('requestfinished', request => { const part = partOf(request.url()); if (part) loaded.add(part) })
    await page.goto('/')
    await expect.poll(() => [...loaded].sort(), { timeout: 15_000 }).toEqual(PARTS)
  })

  test('do not load the page again when they fail', async ({ page }) => {
    const documents = countDocuments(page)
    const failed: string[] = []
    await page.route(url => partOf(url.href) !== undefined, route => { failed.push(partOf(route.request().url())!); return route.abort() })
    await page.goto('/')
    await expect.poll(() => new Set(failed).size, { timeout: 15_000 }).toBe(PARTS.length)
    await page.waitForTimeout(1000)
    expect(documents()).toBe(1)
  })
})
