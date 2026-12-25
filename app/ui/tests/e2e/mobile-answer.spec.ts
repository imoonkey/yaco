import { test, expect } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// What the user writes on a phone stays, and the button that sends it is in reach.

test.use(DEVICES.phone)
test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64')

let project: FixtureProject
let session: FakeSession
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  session = new FakeSession(project, 'claude')
  session.write('user', 'Look at a.txt')
  for (let i = 0; i < 20; i++) session.write('assistant', `Reply ${i}`)
})
test.afterEach(async () => {
  session?.dispose()
  await project?.dispose()
})

test('Send stays in reach in landscape with the keyboard open, a long draft and an image', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  await page.getByRole('textbox', { name: 'Message' }).fill('看一下\n'.repeat(8))
  await page.getByTestId('chat-image-input').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.getByRole('button', { name: 'Remove image 1' })).toBeVisible()
  await page.setViewportSize({ width: 844, height: 190 })
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: 'Remove image 1' })).toBeInViewport({ ratio: 0.9 })
  expect((await page.getByRole('textbox', { name: 'Message' }).boundingBox())!.height).toBeGreaterThanOrEqual(30)
  await page.getByRole('button', { name: 'Send', exact: true }).tap()
  await expect(page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]').last()).toContainText('看一下')
})

test('a draft of three lines does not move the text on the way back to the chat', async ({ page }) => {
  for (let i = 0; i < 20; i++) session.write('assistant', `More ${i}`)
  await openChat(page, project, session, 'phone')
  await page.getByRole('textbox', { name: 'Message' }).fill('one\ntwo\nthree')
  await page.getByTestId('chat-scroller').evaluate(el => { el.scrollTop = -500 })
  await page.waitForTimeout(300)
  const read = page.getByText('More 2', { exact: true })
  const top = async () => Math.round((await read.boundingBox())!.y)
  const before = await top()
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Browse', exact: true }).tap()
    await page.getByRole('button', { name: 'Terminal', exact: true }).tap()
    await expect(read).toBeVisible()
    expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1)
  }
})

test('a half-written answer outlives a reload, and its card fits above the keyboard', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  session.ask([{ header: 'Tone', question: 'Which tone?', multiSelect: false, options: [{ label: 'Plain', description: 'Short' }, { label: 'Warm', description: 'Friendly' }] }])
  const own = page.getByTestId('chat-question').getByRole('textbox')
  await own.fill('温暖一点')
  await page.reload()
  await expect(own).toHaveValue('温暖一点')

  // The card stays below the prompt bar with the keyboard open, and shows an option in landscape.
  await page.setViewportSize({ width: 390, height: 500 })
  const send = page.getByRole('button', { name: 'Send answer' })
  await expect(send).toBeInViewport({ ratio: 1 })
  expect((await page.getByTestId('chat-question').boundingBox())!.y).toBeGreaterThanOrEqual((await page.getByTestId('chat-view').boundingBox())!.y)
  await page.setViewportSize({ width: 844, height: 190 })
  await expect(send).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('chat-question').getByText('Plain')).toBeInViewport({ ratio: 1 })
})
