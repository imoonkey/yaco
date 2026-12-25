import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// A question that Codex asks while it goes on with its work: no dialog is open, and the
// answer is a message in the input box of the terminal.

const chat = (page: Page) => page.getByTestId('chat-view')
const choices = (page: Page) => page.getByTestId('chat-choices')
const users = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]')
const FRUIT = { title: 'Which fruit do you want?', options: ['Apple', 'Banana', `A long one ${'with many words '.repeat(12)}`] }

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ page, request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'codex')
      session.write('user', 'Build the page')
      session.hook('UserPromptSubmit', 'A')
      await openChat(page, project, session, device)
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    const press = (page: Page, name: string) => {
      const target = choices(page).getByRole('button', { name })
      return device === 'phone' ? target.tap() : target.click()
    }

    test('a tap answers, and only the newest question has choices', async ({ page }) => {
      session.askAside('A', [{ title: 'Which size?', options: ['Small'] }])
      await expect(choices(page).getByRole('button')).toHaveText(['Small'])
      await expect(chat(page).getByText('Small', { exact: true })).toHaveCount(1)
      session.askAside('A', [FRUIT])
      session.write('assistant', 'I go on with the header')
      await expect(choices(page)).toHaveCount(1)
      await expect(choices(page).getByRole('button', { name: 'Small' })).toHaveCount(0)
      for (const option of await choices(page).getByRole('button').all()) {
        const box = (await option.boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(device === 'phone' ? 44 : 32)
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      }
      await press(page, 'Banana')
      await expect(users(page)).toHaveText(['Build the page', 'Banana'])
      await expect(choices(page)).toHaveCount(0)
      await expect(page.getByTestId('chat-sent')).toHaveCount(0)
      await expect(chat(page).getByRole('listitem').getByText('Apple')).toBeVisible()
    })

    test('own words in the composer answer it, also after the turn', async ({ page }) => {
      session.askAside('A', [FRUIT])
      session.hook('Stop', 'A')
      await expect(choices(page).getByRole('button', { name: 'Apple' })).toBeEnabled()
      await chat(page).getByRole('textbox', { name: 'Message' }).fill('A mango')
      await chat(page).getByRole('button', { name: 'Send', exact: true }).click()
      await expect(users(page).last()).toHaveText('A mango')
      await expect(choices(page)).toHaveCount(0)
    })

    test('several questions go out as one message', async ({ page }) => {
      session.askAside('A', [FRUIT, { title: 'Which name?', options: null }])
      const send = choices(page).getByRole('button', { name: 'Send answers' })
      await expect(chat(page).getByText(FRUIT.title)).toHaveCount(1)
      await choices(page).getByText('Banana', { exact: true }).click()
      await expect(send).toBeDisabled()
      await choices(page).getByRole('textbox', { name: 'Your own answer: Which name?' }).fill('list.txt')
      await send.click()
      await expect(users(page).last()).toContainText(/Which fruit do you want\?\s*Answer: Banana\s*> Which name\?\s*Answer: list\.txt/)
      await expect(choices(page)).toHaveCount(0)
    })

    test('the bell says that the agent has a question, until the answer', async ({ page }) => {
      const waits = async () => {
        const { needsYou } = await (await page.request.get('/api/attention/feed')).json() as { needsYou: { message: string; subject: { sessionName?: string } }[] }
        return needsYou.filter(row => row.subject.sessionName === session.name).map(row => row.message)
      }
      session.askAside('A', [FRUIT])
      await expect.poll(waits).toEqual([FRUIT.title])
      await page.getByRole('button', { name: 'Notifications', exact: true }).first().click()
      await expect(page.locator('div.notif-row').filter({ hasText: session.name })).toContainText(`Has a question ${FRUIT.title}`)
      // Its chat is open and in front, so it gets no toast.
      await expect(page.locator('[data-sonner-toast], [data-testid="mobile-notice"]').filter({ hasText: session.name })).toHaveCount(0)
      session.hook('UserPromptSubmit', 'A')
      await expect.poll(waits).toEqual([])
    })
  })
}
