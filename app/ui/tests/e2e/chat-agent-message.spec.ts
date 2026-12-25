import { test, expect } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// A message of another agent is a row with its sender, apart from what the user wrote.

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      let session: FakeSession

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('shows who sent it, opens to all of it, and is no prompt of the user', async ({ page }) => {
        session.write('user', 'Start the workers.')
        session.write('assistant', 'Two workers run.')
        session.write('user', '<yaco-message from="w-login">\nLogin is done.\nReport: /repo/report-login.md\n</yaco-message>')
        if (provider === 'claude') {
          session.write('peer', 'w-theme', 'Theme is blocked.\nWhich colour?')
          session.write('inbox', '<yaco-message from="w-inbox">\nThe inbox works.\nNo paste.\n</yaco-message>')
        }
        await openChat(page, project, session, device)

        const scroller = page.getByTestId('chat-scroller')
        const row = scroller.getByRole('button', { name: 'w-login Login is done.' })
        await expect(row).toBeVisible()
        await expect(scroller.locator('.chat-bubble')).toHaveText(['Start the workers.'])
        await expect(scroller.getByText('yaco-message')).toHaveCount(0)
        await expect(scroller.getByText('report-login.md')).toHaveCount(0)
        await row.click()
        await expect(scroller.getByText('report-login.md')).toBeVisible()
        if (provider === 'claude') {
          await expect(scroller.getByRole('button', { name: 'w-theme Theme is blocked.' })).toBeVisible()
          await expect(scroller.getByRole('button', { name: 'w-inbox The inbox works.' })).toBeVisible()
          await expect(scroller.getByText('Another Claude session')).toHaveCount(0)
        }

        const draft = page.getByTestId('chat-view').locator('textarea')
        await draft.click()
        await page.keyboard.press('ArrowUp')
        await expect(draft).toHaveValue('Start the workers.')
      })
    })
  }
}
