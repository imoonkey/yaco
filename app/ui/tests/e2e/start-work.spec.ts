import { test, expect, type Page } from '@playwright/test'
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

async function openWithSlowStart(page: Page, onStart = () => {}): Promise<void> {
  await page.route('**/api/sessions/start', async (route) => {
    onStart()
    await new Promise(resolve => setTimeout(resolve, 800))
    session = new FakeSession(project, 'claude')
    await route.fulfill({ json: { name: session.name } })
  })
  await page.route('**/api/sessions/*/started', route => route.fulfill({ json: { takesInput: true } }))
  await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
}

test('words that are typed at once after New are in the message, and come back when the session ends', async ({ page }) => {
  let starts = 0
  await openWithSlowStart(page, () => { starts++ })
  await page.getByRole('button', { name: 'New Claude' }).click()
  await page.keyboard.type('fix the bug in add', { delay: 20 })
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('fix the bug in add')
  await page.keyboard.type(' now')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('fix the bug in add now')
  expect(starts).toBe(1)

  session!.dispose()
  await expect(page.getByText('Its draft was not sent')).toBeVisible({ timeout: 30_000 })
})

test('a Chinese composition that is open when the chat comes goes on, and its text is in the message', async ({ page }) => {
  await openWithSlowStart(page)
  const ime = await page.context().newCDPSession(page)
  const compose = (text: string) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })

  await page.getByRole('button', { name: 'New Claude' }).click()
  await ime.send('Input.insertText', { text: '修复' })
  await compose("ni'hao")
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(message).toBeEditable()
  await compose("ni'hao'a")
  await expect(message).toHaveValue('')
  await ime.send('Input.insertText', { text: '你好啊' })
  await expect(message).toHaveValue('修复你好啊')
  await expect(message).toBeFocused()
  await page.keyboard.type(' ok')
  await expect(message).toHaveValue('修复你好啊 ok')
})
