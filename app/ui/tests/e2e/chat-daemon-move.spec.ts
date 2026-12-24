import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// Claude moves a conversation to its background daemon, under a new session id and in a new
// log. The open chat goes on with it. The files are those of Claude Code 2.1.358.

const chat = (page: Page) => page.getByTestId('chat-view')
const said = (page: Page, text: string) => page.getByTestId('chat-scroller').getByText(text, { exact: true })
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const working = (page: Page) => chat(page).getByTestId('chat-working')

/** From now on, count the frames in which the chat does not show `text`. A reload loses it. */
async function watchFor(page: Page, text: string): Promise<() => Promise<number>> {
  await page.evaluate((text) => {
    const seen = window as unknown as { framesWithout: number }
    seen.framesWithout = 0
    const look = () => {
      if (!document.querySelector('[data-testid="chat-scroller"]')?.textContent?.includes(text)) seen.framesWithout++
      requestAnimationFrame(look)
    }
    look()
  }, text)
  return () => page.evaluate(() => (window as unknown as { framesWithout: number }).framesWithout)
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession

    test.beforeEach(async ({ page, request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
      session.write('user', 'Before the compaction')
      session.write('assistant', 'An old answer')
      session.write('user', 'Fix the build')
      session.write('assistant', 'The build is fixed')
      await openChat(page, project, session, device)
      await expect(said(page, 'The build is fixed')).toBeVisible()
    })
    test.afterEach(async () => {
      try { session?.dispose() } finally { await project.dispose() }
    })

    test('a prompt in the terminal, and its answer, come without a reload', async ({ page }) => {
      await composer(page).fill('My draft')
      const framesWithout = await watchFor(page, 'The build is fixed')
      const { begin } = session.moveToDaemon(2)
      session.hook('SessionStart', '', { source: 'fork' })
      await page.waitForTimeout(500)
      session.hook('UserPromptSubmit', 'A', { prompt: 'Now the tests' }) // Claude logs it after the hook.
      await page.waitForTimeout(1500)
      begin()
      session.write('user', 'Now the tests')
      await expect(said(page, 'Now the tests')).toBeVisible()
      await expect(working(page)).toHaveText(/^Working/)
      session.write('assistant', 'The tests pass')
      session.hook('Stop', 'A')
      await expect(said(page, 'The tests pass')).toBeVisible()
      await expect(working(page)).toHaveText('')

      for (const text of ['Fix the build', 'The build is fixed', 'Now the tests', 'The tests pass']) await expect(said(page, text)).toHaveCount(1)
      await expect(said(page, 'An old answer')).toHaveCount(0) // It is in the old log only.
      await expect(composer(page)).toHaveValue('My draft')
      expect(await framesWithout()).toBe(0)
    })

    test('a turn that runs during the move goes on', async ({ page }) => {
      session.write('user', 'Run the tests')
      session.hook('UserPromptSubmit', 'A')
      const call = session.run('A', 'npm test')
      await expect(page.getByTestId('chat-running')).toContainText('npm test')
      await composer(page).fill('My draft')
      const framesWithout = await watchFor(page, 'Run the tests')
      session.moveToDaemon(4).begin()
      call.end()
      const next = session.run('A', 'npm run lint')
      await expect(page.getByTestId('chat-running')).toContainText('npm run lint')
      next.end()
      session.write('assistant', 'All is clean')
      session.hook('Stop', 'A')
      await expect(said(page, 'All is clean')).toBeVisible()
      await expect(working(page)).toHaveText('')

      for (const text of ['The build is fixed', 'Run the tests', 'All is clean']) await expect(said(page, text)).toHaveCount(1)
      await expect(page.getByTestId('chat-tool-group')).toHaveText('Ran 2 commands')
      await expect(composer(page)).toHaveValue('My draft')
      expect(await framesWithout()).toBe(0)
    })

    test('a message from Chat after the move is there one time', async ({ page }) => {
      const framesWithout = await watchFor(page, 'The build is fixed')
      session.moveToDaemon(2)
      session.hook('SessionStart', '', { source: 'fork' })
      await composer(page).fill('Now the docs')
      await chat(page).getByRole('button', { name: 'Send' }).click()
      await expect(said(page, 'Now the docs')).toBeVisible()
      await expect.poll(() => session.hasLog()).toBe(true) // The message is on screen before the agent has it.
      session.hook('UserPromptSubmit', 'A', { prompt: 'Now the docs' })
      await composer(page).fill('My next draft')
      session.write('assistant', 'The docs are done')
      session.hook('Stop', 'A')
      await expect(said(page, 'The docs are done')).toBeVisible()

      for (const text of ['The build is fixed', 'Now the docs', 'The docs are done']) await expect(said(page, text)).toHaveCount(1)
      await expect(composer(page)).toHaveValue('My next draft')
      expect(await framesWithout()).toBe(0)
    })
  })
}
