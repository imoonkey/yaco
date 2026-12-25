import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, requireEphemeralHome, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// What the agent does now: the clock and the running command, from the hooks of the
// agent to the screen. Each flow runs for both providers and both sizes.

const chat = (page: Page) => page.getByTestId('chat-view')
const row = (page: Page) => chat(page).getByTestId('chat-working')
const running = (page: Page) => page.getByTestId('chat-running')
const group = (page: Page) => page.getByTestId('chat-tool-group')
const seconds = async (page: Page): Promise<number> => {
  const [m, s] = (await page.getByTestId('chat-clock').textContent())!.split(':').map(Number)
  return m! * 60 + s!
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const provider of ['claude', 'codex'] as Provider[]) {
  for (const phone of [true, false]) {
    test.describe(`${provider} ${phone ? 'phone' : 'desktop'}`, () => {
      test.use(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } })
      let project: FixtureProject
      let session: FakeSession

      test.beforeEach(async ({ page, request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
        await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      const open = async (page: Page) => {
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await (phone ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
        await expect(chat(page).getByText('Wait a little')).toBeVisible()
      }

      test('names the command that runs, and says "Ran" only at its end', async ({ page }) => {
        session.write('user', 'Wait a little')
        session.hook('UserPromptSubmit', 'A')
        await open(page)
        await expect(row(page)).toHaveText(/^Working \d:\d\d$/)
        const height = (await row(page).boundingBox())!.height
        const textTop = (await chat(page).getByText('Wait a little').boundingBox())!.y

        const command = `sleep 8; seq 1 30 # ${'a long command '.repeat(20)}`
        const first = session.run('A', command)
        await expect(running(page)).toContainText('sleep 8; seq 1 30', { timeout: 1000 })
        if (provider === 'claude') await expect(group(page)).toHaveText('Running 1 command')
        else await expect(group(page)).toHaveCount(0)
        await expect(page.getByText(/\bRan\b/)).toHaveCount(0)

        // One line, below the messages and above the composer; the Stop button stays in view.
        const box = (await row(page).boundingBox())!
        expect(box.height).toBe(height)
        expect(box.y).toBeGreaterThan(textTop)
        expect(box.y + box.height).toBeLessThanOrEqual((await chat(page).locator('.chat-composer').boundingBox())!.y)
        const line = (await running(page).boundingBox())!
        expect(line.x + line.width).toBeLessThanOrEqual(box.x + box.width)
        const stop = (await chat(page).getByRole('button', { name: 'Stop' }).boundingBox())!
        expect(stop.x + stop.width).toBeLessThanOrEqual(page.viewportSize()!.width)
        if (provider === 'codex') expect((await chat(page).getByText('Wait a little').boundingBox())!.y).toBe(textTop)

        const second = session.run('A', 'npm test')
        await expect(row(page)).toHaveText(/· npm test\+1$/)
        second.end()
        await expect(running(page)).toContainText('sleep 8')
        await expect(group(page)).toHaveText(provider === 'claude' ? 'Ran 1 command, running 1' : /^Ran 1 command(npm test)?$/)
        first.end()
        await expect(running(page)).toHaveCount(0)
        await expect(group(page)).toHaveText(/^Ran 2 commands(npm test|sleep 8)/)
        await expect(row(page)).toHaveText(/^Working/)

        const groupTop = (await group(page).boundingBox())!.y
        session.hook('Stop', 'A')
        await expect(row(page)).toHaveText('')
        expect((await group(page).boundingBox())!.y).toBe(groupTop)
      })

      test('the clock goes on over a permission, and starts again with the next turn', async ({ page }) => {
        session.write('user', 'Wait a little')
        session.hook('UserPromptSubmit', 'A')
        await open(page)
        const call = session.run('A', 'npm test')
        await expect.poll(() => seconds(page)).toBeGreaterThanOrEqual(3)
        session.hook('PermissionRequest', 'A', call.payload)
        await expect(chat(page).getByText('Run this command?')).toBeVisible()
        await expect(row(page)).toHaveText('')
        call.end()
        await expect(row(page)).toHaveText(/^Working/)
        expect(await seconds(page)).toBeGreaterThanOrEqual(3)

        // Turn A was interrupted, so it has no Stop. Its late hooks change nothing.
        session.run('A', 'a lost command')
        session.write('interrupted')
        await expect(running(page)).toHaveCount(0)
        await expect(page.getByText(/[Rr]unning/)).toHaveCount(0)
        session.write('user', 'Now this')
        session.hook('UserPromptSubmit', 'B')
        session.run('B', 'npm run build')
        session.hook('Stop', 'A')
        await expect(running(page)).toHaveText('· npm run build')
        expect(await seconds(page)).toBeLessThan(3)
      })

      test('a running command makes no attention event', async ({ page }) => {
        const events = () => {
          const file = join(requireEphemeralHome(), 'projects', project.name, 'events.jsonl')
          return existsSync(file) ? readFileSync(file, 'utf-8').split('\n').filter(line => line.includes(session.name)) : []
        }
        session.write('user', 'Wait a little')
        session.hook('UserPromptSubmit', 'A')
        await open(page)
        const calls = Array.from({ length: 5 }, (_, n) => session.run('A', `echo ${n}`))
        await expect(row(page)).toContainText('+4')
        for (const call of calls) call.end()
        await expect(running(page)).toHaveCount(0)
        await page.waitForTimeout(2500) // Longer than the debounce of the attention engine.
        expect(events()).toEqual([])
        session.hook('Stop', 'A')
        expect(readdirSync(join(requireEphemeralHome(), 'running', session.name)).filter(file => file !== 'background.json')).toEqual([])
        await expect.poll(() => events().length).toBe(1) // The turn that ended, so the look above can see one.
      })
    })
  }
}
