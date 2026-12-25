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

/** Longer than the time that the page needs to change what it shows. */
const slowDocument = (page: Page, ms = 1000) => page.route(url => url.pathname === '/', async route => {
  await new Promise(resolve => setTimeout(resolve, ms))
  await route.continue()
})

test('the switch to Terminal gets the new build and keeps the draft', async ({ page }) => {
  await loadNothingAhead(page)
  await openChat(page, project, session, 'phone')
  let missing = 0
  await page.route('**/assets/Terminal-*.js', route => (missing++ === 0 ? answerMissing(route) : route.continue()))
  await slowDocument(page)
  await page.getByRole('textbox', { name: 'Message' }).fill('my draft')
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.locator('.xterm')).toBeVisible()
  expect(missing).toBe(2)
  await page.getByRole('button', { name: 'Show chat' }).tap()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('my draft')
})

test('the switch to Tasks gets the new build also while another part loads ahead', async ({ page }) => {
  await page.route('**/assets/Terminal-*.js', () => new Promise(() => {})) // The first one ahead. Never answered.
  const ahead = page.waitForRequest('**/assets/Terminal-*.js')
  await openChat(page, project, session, 'phone')
  await ahead
  let missing = 0
  await page.route('**/assets/TaskScreen-*.js', route => (missing++ === 0 ? answerMissing(route) : route.continue()))
  await slowDocument(page)
  await page.getByRole('button', { name: 'Tasks', exact: true }).tap()
  await expect(page.locator('[data-task-screen]')).toBeVisible()
  expect(missing).toBe(2)
})

test('a new build that does not come has a button', async ({ page }) => {
  await loadNothingAhead(page)
  await openChat(page, project, session, 'phone')
  let missing = 0
  await page.route('**/assets/TaskScreen-*.js', route => (missing++ === 0 ? answerMissing(route) : route.continue()))
  let documents = 0
  await page.route(url => url.pathname === '/', route => (documents++ === 0 ? undefined : route.continue()))
  await page.getByRole('button', { name: 'Tasks', exact: true }).tap()
  await expect(page.getByText('Loading the new version')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reload' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Reload' }).tap()
  await expect(page.locator('[data-task-screen]')).toBeVisible()
})

test('a file that never loads gives a message and no blank page', async ({ page }) => {
  await loadNothingAhead(page)
  await openChat(page, project, session, 'phone')
  let reloads = 0
  page.on('request', request => { if (request.isNavigationRequest()) reloads++ })
  let missing = 0
  await page.route('**/assets/Terminal-*.js', route => { missing++; return answerMissing(route) })
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.getByRole('alert').getByRole('button', { name: 'Reload' })).toBeVisible()
  expect(missing).toBe(2)
  await page.waitForTimeout(1500)
  expect(reloads).toBe(1) // And no loop.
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
    let documents = 0
    const failed: string[] = []
    page.on('request', request => { if (request.isNavigationRequest()) documents++ })
    await page.route(url => partOf(url.href) !== undefined, route => { failed.push(partOf(route.request().url())!); return route.abort() })
    await page.goto('/')
    await expect.poll(() => new Set(failed).size, { timeout: 15_000 }).toBe(PARTS.length)
    await page.waitForTimeout(1000)
    expect(documents).toBe(1)
  })
})
