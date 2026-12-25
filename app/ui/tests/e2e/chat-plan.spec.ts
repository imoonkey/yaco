import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// A plan of Claude, answered in Chat: real hooks, server and CLI, and a fake agent that takes
// the keys as the plan dialog does.

const card = (page: Page) => page.getByTestId('chat-plan')
const button = (page: Page, name: string) => card(page).getByRole('button', { name })
const lastUser = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]').last()
const PLAN = { kind: 'plan' as const, path: '', plan: '# Add a file\n\n1. Create `hello.txt` with **hi**.\n2. Read it.\n' }

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
      session.write('user', 'Plan it')
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    test('Approve takes the row that asks for each edit', async ({ page }) => {
      await openChat(page, project, session, device)
      session.request(PLAN)
      await button(page, 'Approve').click()
      await expect(lastUser(page)).toHaveText('TOOK row 2')
      await expect(card(page)).toHaveCount(0)
    })

    test('the other row that approves is taken by its own button', async ({ page }) => {
      await openChat(page, project, session, device)
      session.request(PLAN)
      const other = button(page, 'Yes, and use auto mode')
      await expect(other).toHaveText(device === 'phone' ? 'Use auto mode' : 'Yes, and use auto mode', { useInnerText: true })
      await other.click()
      await expect(lastUser(page)).toHaveText('TOOK row 1')
      await expect(card(page)).toHaveCount(0)
    })

    test('Refuse closes the dialog', async ({ page }) => {
      await openChat(page, project, session, device)
      session.request(PLAN)
      await button(page, 'Refuse').click()
      await expect(lastUser(page)).toHaveText('TOOK denied')
      await expect(card(page)).toHaveCount(0)
    })

    test('a text goes to the agent with the refusal', async ({ page }) => {
      await openChat(page, project, session, device)
      session.request(PLAN)
      await card(page).getByRole('textbox').fill('Use Postgres, not files, and say in the plan how long each of the steps takes and why\n2 files, not one')
      await expect(button(page, 'Approve')).toHaveCount(0)
      await button(page, 'Ask for changes').click()
      await expect(lastUser(page)).toHaveText('TOOK refused: Use Postgres, not files, and say in the plan how long each of the steps takes and why\n2 files, not one', { timeout: 15_000 })
      await expect(card(page)).toHaveCount(0)
    })

    test('the menu of Codex: Implement, and then Stay in Plan mode for another plan', async ({ page }) => {
      const codex = new FakeSession(project, 'codex')
      try {
        codex.write('user', 'Plan it')
        await openChat(page, project, codex, device)
        codex.planMenu(PLAN.plan)
        await expect(card(page)).toContainText('Implement this plan?')
        await expect(card(page).getByRole('textbox')).toHaveCount(0)
        await expect(page.getByTestId('chat-scroller')).toContainText('Create hello.txt with hi.')
        await button(page, 'Implement').click()
        await expect(lastUser(page)).toHaveText('TOOK implement')
        await expect(card(page)).toHaveCount(0)

        codex.planMenu('Another plan')
        await button(page, 'Stay in Plan mode').click()
        await expect(lastUser(page)).toHaveText('TOOK stay')
        await expect(card(page)).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: 'Message' })).toBeEditable()
      } finally {
        codex.dispose()
      }
    })

    test('when somebody is at the text in the terminal, only Open Terminal is left', async ({ page }) => {
      await openChat(page, project, session, device)
      session.request(PLAN)
      await expect(button(page, 'Approve')).toBeVisible()
      session.press('Down', 'Down')
      await expect(card(page)).toContainText('Somebody began')
      await expect(card(page).getByRole('button')).toHaveText(['Open Terminal'])
    })
  })
}
