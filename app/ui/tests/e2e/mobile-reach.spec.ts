import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// On a small phone nothing is outside of the screen, back goes one step and does not leave the
// app, and a wake does not wait for a dead connection.

test.use({ ...DEVICES.phone, viewport: { width: 360, height: 740 } })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

let project: FixtureProject
let session: FakeSession
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  session = new FakeSession(project, 'claude')
  session.write('user', 'Look at README.md')
  session.write('assistant', 'It is in `README.md`.')
})
test.afterEach(async () => {
  try { session.dispose() } finally { await project.dispose() }
})

const pane = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const back = (page: Page) => page.evaluate(() => window.history.back())
const layers = (page: Page) => page.evaluate(() => (window.history.state as { layers?: number } | null)?.layers ?? 0)
const inWidth = async (page: Page, target: ReturnType<Page['locator']>) => {
  const box = (await target.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
}

test('the bell and the terminal keys are inside a screen of 360 px', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  await pane(page, 'Notifications').tap()
  const title = page.getByText('Notifications', { exact: true })
  await expect(title).toBeVisible()
  await inWidth(page, title.locator('../..'))
  await page.getByRole('button', { name: 'Close', exact: true }).tap()
  await expect(title).toHaveCount(0)
  await pane(page, 'Show terminal').tap()
  await inWidth(page, pane(page, 'Show more terminal keys'))
})

test('back closes what is open, then goes the way that the user came', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  await page.getByTestId('chat-scroller').getByText('README.md', { exact: true }).last().tap()
  await expect(page.getByTestId('mobile-editor-tabs')).toBeVisible()

  await page.getByRole('button', { name: /^Usage/ }).tap()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect.poll(() => layers(page)).toBe(3)
  await back(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('mobile-editor-tabs')).toBeVisible()

  // One that the user closes in the page costs no step.
  await page.getByRole('button', { name: /^Usage/ }).tap()
  await page.getByRole('button', { name: 'Close usage details' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => layers(page)).toBe(2)
  await back(page)
  await expect(page.getByTestId('chat-view')).toBeVisible()
  await back(page)
  await expect(page.getByTestId('mobile-browse')).toBeVisible()
  expect(await layers(page)).toBe(0)
})

test('back keeps a form that the user fills in', async ({ page }) => {
  await page.goto('/')
  await waitForAppReady(page)
  await page.getByRole('button', { name: 'Schedules', exact: true }).tap()
  await page.getByRole('button', { name: 'New schedule' }).tap()
  const name = page.getByPlaceholder('nightly-tests')
  await name.fill('mine')
  await expect.poll(() => layers(page)).toBe(1)
  await back(page)
  await expect.poll(() => layers(page)).toBe(1)
  await expect(name).toHaveValue('mine')
})

test('back goes to Browse also after a reload in the chat', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  await expect.poll(() => layers(page)).toBe(1)
  await page.reload()
  await expect(page.getByTestId('chat-view')).toBeVisible()
  await back(page)
  await expect(page.getByTestId('mobile-browse')).toBeVisible()
  await expect(pane(page, 'Browse')).toBeVisible()
})

test('after a sleep, a read on a dead connection is sent again', async ({ page }) => {
  let dead = false
  await page.route('**/api/**', async route => { if (!dead) await route.continue() })
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await page.getByText(session.name, { exact: true }).first().tap()
  await expect(page.getByTestId('chat-scroller').getByText('Look at README.md')).toBeVisible()
  const show = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await show(true)
  session.write('assistant', 'Written during the sleep')
  dead = true
  const asked = page.waitForRequest('**/api/sessions/*/chat*')
  await show(false)
  await asked
  await page.waitForTimeout(2500) // The first new try is lost too.
  dead = false
  await expect(page.getByTestId('chat-scroller').getByText('Written during the sleep')).toBeVisible({ timeout: 8000 })
})
