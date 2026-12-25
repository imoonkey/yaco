import { test, expect } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession } from './helpers/chat'
import { createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

let project: FixtureProject
let session: FakeSession | null

test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  session = null
})
test.afterEach(async () => {
  try { session?.dispose() } finally { await project.dispose() }
})

test('words that are typed at once after New are in the message, and come back when the session ends', async ({ page }) => {
  let starts = 0
  await page.route('**/api/sessions/start', async (route) => {
    starts++
    await new Promise(resolve => setTimeout(resolve, 800))
    session = new FakeSession(project, 'claude')
    await route.fulfill({ json: { name: session.name } })
  })
  await page.route('**/api/sessions/*/started', route => route.fulfill({ json: { takesInput: true } }))
  await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)

  await page.getByRole('button', { name: 'New Claude' }).click()
  await page.keyboard.type('fix the bug in add', { delay: 20 })
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('fix the bug in add')
  await page.keyboard.type(' now')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('fix the bug in add now')
  expect(starts).toBe(1)

  session!.dispose()
  await expect(page.getByText('Its draft was not sent')).toBeVisible({ timeout: 30_000 })
})
