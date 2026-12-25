import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// A permission request of an agent, answered in Chat: the real hooks write the record, the
// real server compares it with the screen, and `yaco agent answer` presses one key in a
// tmux pane where a fake agent takes it as the TUI of its provider does.

const card = (page: Page) => page.getByTestId('chat-permission')
const lastUser = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]').last()
const button = (page: Page, name: string) => card(page).getByRole('button', { name })
const command = (text: string) => ({ kind: 'command' as const, command: text, description: 'Run it' })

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
        session.write('user', 'Build the page')
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('Allow once runs the command, and the next request asks again', async ({ page }) => {
        await openChat(page, project, session, device)
        session.request(command('echo one >> a.txt'))
        await expect(card(page)).toContainText('echo one >> a.txt')
        await expect(card(page)).toContainText(project.path)
        await button(page, 'Allow once').click()
        await expect(lastUser(page)).toHaveText('TOOK once')
        await expect(card(page)).toHaveCount(0)
        session.request(command('echo two >> a.txt'))
        await expect(card(page)).toContainText('echo two >> a.txt')
        await expect(button(page, 'Allow once')).toBeVisible()
      })

      test('Deny ends the turn', async ({ page }) => {
        await openChat(page, project, session, device)
        session.request(command('echo one >> a.txt'))
        // Somebody left the cursor on "always allow" in the terminal.
        await expect(button(page, 'Deny')).toBeVisible()
        session.press('Down')
        await button(page, 'Deny').click()
        await expect(lastUser(page)).toHaveText('TOOK denied')
        await expect(card(page)).toHaveCount(0)
        await expect(page.getByTestId('chat-view').getByRole('textbox', { name: 'Message' })).toBeEnabled()
      })

      test('a request that a scroll hides comes back with one button', async ({ page }) => {
        test.skip(provider === 'codex', 'Codex does not hide its dialog')
        await openChat(page, project, session, device)
        session.request(command('echo one >> a.txt'))
        await expect(button(page, 'Allow once')).toBeEnabled()
        session.press('PageUp')
        const scroll = page.getByRole('button', { name: 'Scroll terminal down' })
        await expect(scroll).toBeVisible()
        await expect(button(page, 'Allow once')).toHaveCount(0)
        const box = (await scroll.boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual(DEVICES[device].viewport.height)
        await page.screenshot({ path: test.info().outputPath('scrolled-up.png') })
        await scroll.click()
        await button(page, 'Allow once').click()
        await expect(lastUser(page)).toHaveText('TOOK once')
      })

      test('a long command is passed before Allow once, inside the card', async ({ page }) => {
        await openChat(page, project, session, device)
        // It fits the terminal of 30 rows, but not the card.
        session.request(command(Array.from({ length: 11 }, (_, i) => `echo ${'word '.repeat(12)}${i}`).join('\n')))
        await expect(card(page)).toBeVisible()
        const box = (await card(page).boundingBox())!
        expect(box.height).toBeLessThanOrEqual(DEVICES[device].viewport.height * 0.6 + 1)
        expect(box.x + box.width).toBeLessThanOrEqual(DEVICES[device].viewport.width)
        expect(await card(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
        const allow = button(page, 'Allow once')
        const [text, below] = [(await card(page).locator('pre').boundingBox())!, (await allow.boundingBox())!]
        expect(below.y).toBeGreaterThanOrEqual(text.y + text.height)
        if (device === 'phone') {
          expect(below.height).toBeGreaterThanOrEqual(44)
          await expect(allow).not.toBeInViewport()
        }
        await allow.click()
        await expect(lastUser(page)).toHaveText('TOOK once')
      })

      test('a stale card for a request that another one replaced presses nothing', async ({ page }) => {
        await openChat(page, project, session, device)
        session.request(command('echo one >> a.txt'))
        await expect(button(page, 'Allow once')).toBeEnabled()
        await page.route('**/prompt', () => {}) // The card keeps what it shows.
        session.press('Escape')
        await expect(lastUser(page)).toHaveText('TOOK denied')
        session.request(command('echo two >> a.txt'), { replaces: true })
        const [refused] = await Promise.all([page.waitForResponse('**/answer'), button(page, 'Allow once').click()])
        expect(refused.status()).toBe(409)
        await expect(lastUser(page)).toHaveText('TOOK denied')
      })
    })
  }
}
