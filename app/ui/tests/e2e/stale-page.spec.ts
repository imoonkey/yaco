import { test, expect } from '@playwright/test'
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

test('the switch to Terminal gets the new build and keeps the draft', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  let missing = 0
  await page.route('**/assets/Terminal-*.js', route => (missing++ === 0 ? route.fulfill({ status: 404, body: 'Not found' }) : route.continue()))
  await page.getByRole('textbox', { name: 'Message' }).fill('my draft')
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.locator('.xterm')).toBeVisible()
  expect(missing).toBe(2)
  await page.getByRole('button', { name: 'Show chat' }).tap()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('my draft')
})

test('a file that never loads gives a message and no blank page', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  let missing = 0
  await page.route('**/assets/Terminal-*.js', route => { missing++; return route.fulfill({ status: 404, body: 'Not found' }) })
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
  await page.waitForTimeout(1500)
  expect(missing).toBe(2) // One reload, and no loop.
})
