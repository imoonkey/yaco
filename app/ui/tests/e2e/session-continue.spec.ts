import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, type Device } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The menu item of a session row that continues its work in a new session. The start
// itself is not made: it would run a real provider. The route has a test in app/server.

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const row = (page: Page, name: string, device: Device) =>
  (device === 'phone' ? page : activityPanel(page)).getByText(name, { exact: true }).first()

async function openMenu(page: Page, name: string, device: Device): Promise<void> {
  if (device === 'desktop') return row(page, name, device).click({ button: 'right' })
  const box = (await row(page, name, device).boundingBox())!
  const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints })
  await page.waitForTimeout(500) // A long press is 350 ms.
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

for (const device of ['desktop', 'phone'] as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let old: FakeSession
    let next: FakeSession | null

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      old = new FakeSession(project, 'claude')
      next = null
    })
    test.afterEach(async () => {
      try { for (const session of [old, next]) session?.dispose() } finally { await project.dispose() }
    })

    test('continues a session in the other provider', async ({ page }) => {
      const requests: unknown[] = []
      await page.route(`**/api/sessions/${old.name}/continue`, async (route) => {
        requests.push(route.request().postDataJSON())
        next = new FakeSession(project, 'codex')
        next.write('user', 'Continue the work')
        await route.fulfill({ json: { name: next.name } })
      })
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
      await expect(row(page, old.name, device)).toBeVisible()

      await openMenu(page, old.name, device)
      await expect(page.getByRole('menuitem', { name: 'Continue in Claude (fresh context)', exact: true })).toBeVisible()
      const item = page.getByRole('menuitem', { name: 'Continue in Codex', exact: true })
      await (device === 'phone' ? item.tap() : item.click())

      // A phone opens a session in Chat, a desktop in Terminal.
      const [view, text] = device === 'phone'
        ? [page.getByTestId('chat-view'), 'Continue the work'] as const
        : [page.locator('.yaco-terminal-xterm').filter({ visible: true }), 'FAKE AGENT READY'] as const
      await expect(view).toContainText(text)
      expect(requests).toEqual([{ provider: 'codex' }])
      expect(old.clients()).toBe(0)
    })

    test('says why a session cannot be continued', async ({ page }) => {
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
      await expect(row(page, old.name, device)).toBeVisible()
      await page.route(`**/api/sessions/${old.name}/continue`, route => route.fulfill({ status: 409, json: { error: 'the session has no transcript yet' } }))
      await openMenu(page, old.name, device)
      const item = page.getByRole('menuitem', { name: 'Continue in Codex', exact: true })
      await (device === 'phone' ? item.tap() : item.click())
      await expect(page.getByText('the session has no transcript yet')).toBeVisible()
      await expect(row(page, old.name, device)).toBeVisible()
    })
  })
}
