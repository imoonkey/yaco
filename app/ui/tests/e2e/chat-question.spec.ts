import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { createFixtureProject, type FixtureProject, terminalText } from './helpers/workspace'

// A question of an agent, answered in Chat: the real hook writes the record, the real
// server compares it with the screen, and `yaco agent answer` presses the keys in a tmux
// pane where a fake agent takes them as the TUI of its provider does.

const chat = (page: Page) => page.getByTestId('chat-view')
const card = (page: Page) => page.getByTestId('chat-question')
const lastUser = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]').last()
const send = (page: Page) => card(page).getByRole('button', { name: 'Send answer' })
const question = (header: string, multiSelect: boolean, labels: string[]) => ({
  header, question: `Which ${header.toLowerCase()} do you want?`, multiSelect,
  options: labels.map(label => ({ label, description: `The ${label.toLowerCase()} one` })),
})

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

      test('answers one question with an option', async ({ page }) => {
        await openChat(page, project, session, device)
        session.ask([question('Size', false, ['Small', 'Large'])])
        await expect(card(page)).toContainText('Which size do you want?')
        await expect(send(page)).toBeDisabled()
        await card(page).getByText('The large one').click()
        await expect(card(page).getByRole('radio', { name: 'Large' })).toBeChecked()
        await send(page).click()
        await expect(lastUser(page)).toHaveText('ANSWERED Large')
        await expect(card(page)).toHaveCount(0)
        await expect(chat(page).getByTestId('chat-working')).toHaveText(/^Working/)
      })

      test('answers several questions at once, with own words', async ({ page }) => {
        const multi = provider === 'claude' // Codex has no multi select.
        await openChat(page, project, session, device)
        session.ask([
          question('Layout', false, ['Columns', 'One page']), question('Extras', multi, ['Lid', 'Bag', 'Box']), question('Size', false, ['Small', 'Large']),
        ])
        const field = (name: string) => card(page).getByRole('group', { name: `Which ${name} do you want?` })
        const next = card(page).getByRole('button', { name: 'Next' })
        await expect(card(page)).toContainText('1 of 3')
        await expect(next).toBeDisabled()
        await field('layout').getByRole('textbox').fill('my own\nlayout')
        await expect(field('layout').getByRole('radio', { name: 'Something else' })).toBeChecked()
        await next.click()
        await page.waitForTimeout(450) // The second tap of a double tap does nothing.
        await field('extras').getByText('The lid one').click()
        if (multi) {
          await field('extras').getByText('The box one').click()
          await field('extras').getByRole('textbox').fill('kiwi')
          await next.click()
        }
        await expect(field('size')).toBeVisible()
        await expect(send(page)).toBeDisabled()
        await page.waitForTimeout(450)
        await field('size').getByText('The small one').click()
        await expect(send(page)).toBeEnabled()

        // The choices outlive a switch of view and a hidden pane.
        await card(page).getByRole('button', { name: 'Open Terminal' }).click()
        await page.getByRole('button', { name: 'Show chat', exact: true }).click()
        await expect(field('layout').getByRole('textbox')).toHaveValue('my own\nlayout')
        for (let i = 0; i < 2; i++) {
          await next.click()
          await page.waitForTimeout(450)
        }

        const box = (await card(page).boundingBox())!
        expect(box.height).toBeLessThanOrEqual(DEVICES[device].viewport.height * 0.6 + 1)
        const row = (await field('size').getByText('The small one').locator('xpath=ancestor::label').boundingBox())!
        expect(row.height).toBeGreaterThanOrEqual(44)
        expect(box.x + box.width).toBeLessThanOrEqual(DEVICES[device].viewport.width)
        await expect(send(page)).toBeInViewport({ ratio: 1 })
        const message = chat(page).getByRole('textbox', { name: 'Message' })
        await message.fill('for later')
        await expect(chat(page).getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
        await message.press('ControlOrMeta+Enter')
        await expect(message).toHaveValue('for later')

        await send(page).click()
        await expect(lastUser(page)).toHaveText(`ANSWERED my own layout | ${multi ? 'Lid, Box, kiwi' : 'Lid'} | Small`)
        await expect(message).toHaveValue('for later')
      })

      test('a question that somebody began in the terminal is finished there', async ({ page }) => {
        await openChat(page, project, session, device)
        session.ask([question('Size', false, ['Small', 'Large']), question('Extras', false, ['Lid', 'Bag'])])
        await expect(card(page).getByRole('button', { name: 'Next' })).toBeVisible()
        session.press('Enter')
        await expect(card(page)).toContainText('Finish it there')
        await expect(send(page)).toHaveCount(0)
        await expect(card(page).getByRole('radio', { name: 'Small' })).toBeDisabled()
        await card(page).getByRole('button', { name: 'Open Terminal' }).click()
        await expect.poll(() => terminalText(page.locator('.yaco-terminal-xterm'))).toContain('Which extras do you want?')
      })

      test('a dialog that changed since the last look gets no key', async ({ page }) => {
        await openChat(page, project, session, device)
        session.ask([question('Size', false, ['Small', 'Large'])], { reports: false })
        await card(page).getByText('The large one').click()
        await expect(send(page)).toBeEnabled()
        // The card keeps what it shows: no look comes before the tap.
        await page.route('**/prompt', () => {})
        session.press('Enter')
        await expect(lastUser(page)).toHaveText('ANSWERED Small')
        const [refused] = await Promise.all([page.waitForResponse('**/answer'), send(page).click()])
        expect(refused.status()).toBe(409)
        await expect(lastUser(page)).toHaveText('ANSWERED Small')
      })
    })
  }
}
