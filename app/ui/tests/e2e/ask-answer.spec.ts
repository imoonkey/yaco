import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// "Write an answer" in the bell: the quote goes to the input of the agent, and the user sends it.

const QUESTION = '要合并 PR 12 "new cache" 吗? It goes to all customers at once, and it needs a restart of each server, so a part of the pages is slow for some minutes.'
const START = `> ${QUESTION}\nMy answer: `
const message = (page: Page) => page.getByTestId('chat-view').getByRole('textbox', { name: 'Message' })
const letters = (text: string) => text.replace(/\s/g, '')

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ page, request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
      session.write('user', 'Build the page')
      session.hook('UserPromptSubmit', 'A', { prompt: 'Build the page' })
      session.fileAsk(QUESTION, ['Merge now', 'Do not merge'])
      // The rows of other specs would come and go above it, and each move locks its buttons again.
      await page.route('**/api/attention/feed*', async (route) => {
        const response = await route.fetch()
        const feed = await response.json() as { needsYou: { subject: { sessionName?: string } }[] }
        await route.fulfill({ response, json: { ...feed, needsYou: feed.needsYou.filter(({ subject }) => subject.sessionName === session.name) } })
      })
      await openChat(page, project, session, device)
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    const row = (page: Page) => page.locator('.notif-row').filter({ hasText: session.name })
    const press = (page: Page, name: string) => {
      const button = page.getByRole('button', { name, exact: true })
      return device === 'phone' ? button.tap() : button.click()
    }
    async function writeAnswer(page: Page): Promise<void> {
      await press(page, 'Notifications')
      const button = row(page).getByRole('button', { name: 'Write an answer' })
      await expect(button).toHaveAttribute('aria-disabled', 'false')
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(device === 'phone' ? 44 : 28)
      await (device === 'phone' ? button.tap() : button.click())
      await expect(page.locator('.notif-row')).toHaveCount(0)
    }

    test('Chat: the user goes on after the quote, and the question closes with the message', async ({ page }) => {
      await writeAnswer(page)
      await expect(message(page)).toHaveValue(START)
      await expect(message(page)).toBeFocused()
      await page.keyboard.type('yes, 明天')
      await writeAnswer(page)
      await expect(message(page)).toHaveValue(`${START}yes, 明天`)
      await expect(message(page)).toBeFocused()
      await press(page, 'Notifications')
      await expect(row(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('.notif-row')).toHaveCount(0)
      await press(page, 'Send')
      await expect(page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]').last()).toContainText('明天')
      session.hook('UserPromptSubmit', 'A', { prompt: `${START}yes, 明天` })
      await press(page, 'Notifications')
      await expect(row(page)).toHaveCount(0)
    })

    test('Chat: another draft stays as it is, and the quote can be copied', async ({ page }) => {
      await message(page).fill('half a sentence')
      await writeAnswer(page)
      await expect(page.getByText('the input has another draft')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
      await expect(message(page)).toHaveValue('half a sentence')
      await expect(message(page)).toBeFocused()
    })

    test('Terminal: the text is in the input box of the agent, one time, and is not sent', async ({ page }) => {
      await press(page, 'Show terminal')
      await expect.poll(() => session.clients()).toBe(1)
      await page.route('**/api/attention/draft', async (route) => {
        await new Promise(resolve => setTimeout(resolve, 1000))
        await route.continue()
      }, { times: 1 })
      await writeAnswer(page)
      await page.keyboard.type('y')
      await expect.poll(() => letters(session.screen())).toContain(`${letters(START)}y`)
      await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
      await page.keyboard.type('es')
      await expect.poll(() => letters(session.screen())).toContain(`${letters(START)}yes`)
      const answered = page.waitForResponse('**/api/attention/draft')
      await writeAnswer(page)
      expect((await answered).status()).toBe(204)
      expect(letters(session.screen()).split(letters(START))).toHaveLength(2)
    })
  })
}
