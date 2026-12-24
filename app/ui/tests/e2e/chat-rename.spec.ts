import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, type FixtureProject } from './helpers/workspace'

// The user renames a session in the session list while its chat has a draft and an image.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const chat = (page: Page) => page.getByTestId('chat-view').filter({ visible: true }).last()
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const image = (page: Page) => chat(page).getByRole('button', { name: /^Remove image/ })
const row = (page: Page, name: string, device: Device) => (device === 'phone' ? page : activityPanel(page)).getByText(name, { exact: true }).first()

async function showList(page: Page, device: Device): Promise<void> {
  const browse = page.getByRole('button', { name: 'Browse', exact: true })
  if (device === 'phone' && await browse.isVisible()) await browse.click()
}

async function renameInList(page: Page, session: FakeSession, to: string, device: Device): Promise<void> {
  await showList(page, device)
  await row(page, session.name, device).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const done = page.waitForResponse(res => res.url().endsWith('/rename'))
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(to)
  await page.keyboard.press('Enter')
  expect((await done).ok()).toBe(true)
  session.name = to
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      const sessions: FakeSession[] = []
      const start = () => {
        const session = new FakeSession(project, provider)
        sessions.push(session)
        return session
      }
      test.beforeEach(async ({ request }) => { project = await createFixtureProject(request) })
      test.afterEach(async () => {
        try { for (const session of sessions.splice(0)) session.dispose() } finally { await project.dispose() }
      })

      const keepsDraft = async (page: Page, session: FakeSession) => {
        const holdsAll = async () => {
          await expect(composer(page)).toHaveValue('not sent yet', { timeout: 3_000 })
          await expect(image(page)).toHaveCount(1)
        }
        await composer(page).fill('not sent yet')
        await chat(page).locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG })
        await expect(image(page)).toHaveCount(1)

        const name = `${session.name}-new`
        await renameInList(page, session, name, device)
        const back = async () => {
          if (device === 'phone' && !await composer(page).isVisible()) await row(page, name, device).click()
        }
        await expect(row(page, name, device)).toBeVisible()
        await back()
        await holdsAll()

        const answer = page.waitForResponse(res => /\/api\/sessions\?/.test(res.url()))
        session.setStatus('processing')
        await answer
        await holdsAll()

        await page.reload()
        await expect(page.getByTestId('chat-view').or(row(page, name, device)).first()).toBeVisible()
        await back()
        await holdsAll()
      }

      test('a rename in the session list keeps the draft and the image', async ({ page }) => {
        const session = start()
        session.write('assistant', 'Hello from the log')
        await openChat(page, project, session, device)
        await keepsDraft(page, session)
      })

      if (device === 'desktop') {
        test('so does one of a chat in a second pane', async ({ page }) => {
          const first = start()
          const session = start()
          await openChat(page, project, first, device)
          await row(page, session.name, device).click({ button: 'right' })
          await page.getByRole('menuitem', { name: 'Open beside' }).click()
          await expect(page.getByTestId('chat-view')).toHaveCount(2)
          await keepsDraft(page, session)
        })
      }
    })
  }
}
