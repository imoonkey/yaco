import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, type Device, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The status bar below the composer, from the log and the hooks of the agent to the screen.
// Each flow runs for both providers and both sizes.

const chat = (page: Page) => page.getByTestId('chat-view')
const bar = (page: Page) => page.getByTestId('chat-status-bar')
const part = (page: Page, name: string) => bar(page).locator(`[data-part="${name}"]`)
const group = (page: Page, n: number) => bar(page).locator('.chat-status-group').nth(n)
const box = async (locator: ReturnType<typeof bar>) => (await locator.boundingBox())!
const composerTop = async (page: Page) => (await box(page.locator('.chat-composer'))).y

const MODEL = {
  claude: {
    answer: { model: 'claude-opus-5-6', effort: 'medium', used: 290_000, window: 1_000_000 }, model: 'Opus 5.6 medium', left: '71% left (1M)',
    next: { model: 'claude-fable-5-2', effort: 'high', used: 850_000, window: 1_000_000 }, nextModel: 'Fable 5.2 high', nextLeft: '15% left (1M)',
    compactLeft: null, bypass: 'bypass permissions on',
  },
  codex: {
    answer: { model: 'gpt-6.3-astra', effort: 'medium', used: 81_196, window: 380_000 }, model: 'gpt-6.3-astra medium', left: '81% left (380k)',
    next: { model: 'gpt-7', effort: 'high', used: 350_000, window: 380_000 }, nextModel: 'gpt-7 high', nextLeft: '8% left (380k)',
    compactLeft: '97% left (380k)', bypass: 'Full Access',
  },
}

/** A checkout as the files of git show it. */
function checkout(project: FixtureProject, folder: string, branch: string): { cwd: string; switchTo: (branch: string) => void } {
  const cwd = join(project.path, folder)
  execFileSync('git', ['init', '-q', '-b', branch, cwd])
  return { cwd, switchTo: next => writeFileSync(join(cwd, '.git', 'HEAD'), `ref: refs/heads/${next}\n`) }
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const provider of ['claude', 'codex'] as Provider[]) {
  for (const device of ['phone', 'desktop'] as Device[]) {
    test.describe(`${provider} ${device}`, () => {
      test.use(DEVICES[device])
      const isPhone = device === 'phone'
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
        await (isPhone ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
        await expect(chat(page).getByText('Hello agent')).toBeVisible()
      }
      const shot = async (page: Page, path: string) => {
        await page.screenshot({ path: `${path}.png` })
        await page.evaluate(() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' })
        await page.screenshot({ path: `${path}-other-theme.png` })
        await page.evaluate(() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' })
      }

      test('follows the agent, and the composer never moves', async ({ page }, info) => {
        const { answer, model, left, next, nextModel, nextLeft, compactLeft, bypass } = MODEL[provider]
        const ux = checkout(project, 'chat-ux', 'task/chat-ux')
        session.write('user', 'Hello agent')
        await open(page)
        const top = await composerTop(page)

        session.cwd = ux.cwd
        session.write('answer', 'First answer', { ...answer, bypass: true })
        await expect(part(page, 'folder')).toHaveText('chat-ux')
        await expect(part(page, 'branch')).toHaveText('(task/chat-ux)')
        await expect(part(page, 'model')).toHaveText(model)
        await expect(part(page, 'context')).toHaveText(left)
        await expect(part(page, 'mode')).toHaveText(bypass)
        if (provider === 'claude') {
          session.hook('SessionStart', 'A', { source: 'startup' })
          session.hook('UserPromptSubmit', 'A')
          session.shell('A', 'b1')
          await expect(part(page, 'background')).toHaveText('1 shell')
          session.shell('A', 'b2')
          await expect(part(page, 'background')).toHaveText('2 shells')
          session.shellEnds('b1')
          await expect(part(page, 'background')).toHaveText('1 shell')
        }
        await shot(page, info.outputPath('bar'))

        // The rows: one beside the other where there is room, else one above the other.
        const [a, b] = [await box(group(page, 0)), await box(group(page, 1))]
        expect([a.height, b.height]).toEqual([16, 16])
        expect(b.y).toBe(isPhone ? a.y + 16 : a.y)
        const composer = await box(page.locator('.chat-composer'))
        expect(a.y).toBeGreaterThanOrEqual(composer.y + composer.height)
        const view = await box(chat(page))
        expect(b.y + b.height).toBeLessThanOrEqual(view.y + view.height)

        // An event that says nothing takes nothing away.
        session.write('run', 'ls', 'a file')
        await expect(page.getByTestId('chat-tool-group')).toBeVisible()
        await expect(part(page, 'context')).toHaveText(left)
        // A switch of the branch is in no record.
        ux.switchTo('task/next')
        await expect(part(page, 'branch')).toHaveText('(task/next)')

        const other = checkout(project, 'other', 'main')
        session.cwd = other.cwd
        session.write('answer', 'Second answer', { ...next, bypass: false })
        await expect(part(page, 'folder')).toHaveText('other')
        await expect(part(page, 'branch')).toHaveText('(main)')
        await expect(part(page, 'model')).toHaveText(nextModel)
        await expect(part(page, 'context')).toHaveText(nextLeft)
        await expect(part(page, 'context')).toHaveAttribute('data-level', provider === 'claude' ? 'low' : 'urgent')
        await expect(part(page, 'mode')).toHaveCount(0)
        session.write('compacted', 21_881, 380_000)
        if (compactLeft) await expect(part(page, 'context')).toHaveText(compactLeft)
        else await expect(part(page, 'context')).toHaveCount(0)
        expect(await composerTop(page)).toBe(top)
      })

      test('cuts the branch at its start, then the folder, and never the rest', async ({ page }, info) => {
        const { answer, model, bypass } = MODEL[provider]
        const long = checkout(project, 'a-folder-with-a-long-name', 'task/a-branch-with-a-very-long-name-that-ends-in-its-task')
        session.cwd = long.cwd
        session.write('answer', 'Old answer', { ...answer, bypass: true })
        for (let n = 0; n < 80; n++) session.write('user', `Prompt ${n}`)
        session.write('user', 'Hello agent')
        await open(page)
        const isCut = (name: string) => part(page, name).evaluate(el => {
          const text = el.matches('[data-part="branch"]') ? el.querySelector('span')! : el
          return text.scrollWidth > text.clientWidth
        })
        const whole = async () => {
          for (const [name, text] of [['model', model], ['mode', bypass]]) {
            await expect(part(page, name)).toHaveText(text)
            expect(await isCut(name)).toBe(false)
          }
          expect(await isCut('context')).toBe(false)
          const { x, width } = await box(part(page, 'mode'))
          expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width)
          const context = await box(part(page, 'context'))
          const bounds = await box(bar(page))
          expect(context.x + context.width).toBeLessThanOrEqual(bounds.x + bounds.width - 12)
        }
        await expect(bar(page)).toContainText(isPhone ? model : 'long-name')
        await whole()
        await shot(page, info.outputPath('long'))
        if (isPhone) {
          expect(await isCut('folder')).toBe(true)
          return
        }
        expect(await isCut('branch')).toBe(true)
        // The end of the branch is on the screen: its last letters are inside of the row.
        const end = await part(page, 'branch').locator('bdi').evaluate(el => {
          const range = document.createRange()
          range.setStart(el.firstChild!, el.textContent!.length - 2)
          range.setEnd(el.firstChild!, el.textContent!.length)
          const letters = range.getBoundingClientRect()
          const seen = el.parentElement!.getBoundingClientRect()
          return letters.left >= seen.left - 1 && letters.right <= seen.right + 1
        })
        expect(end).toBe(true)
        expect(await isCut('folder')).toBe(false)
      })

      test('a split pane has two rows, and as much of the branch as says something', async ({ page }, info) => {
        test.skip(isPhone, 'a desktop')
        const { answer, model, bypass } = MODEL[provider]
        session.cwd = checkout(project, 'chat-ux', 'task/chat-ux').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...answer, bypass: true })
        await open(page)
        await expect(part(page, 'mode')).toHaveText(bypass)
        await page.locator('[data-group-id="group:1"] [data-testid="split-group-right"]').click()
        await expect.poll(async () => (await box(chat(page))).width).toBeLessThan(600)
        // The width of the viewport sets the pane to one like in a full window.
        const resize = (width: number) => expect(async () => {
          const now = (await box(chat(page))).width
          if (Math.abs(now - width) < 4) return
          await page.setViewportSize({ width: Math.round(page.viewportSize()!.width + width - now), height: 800 })
          expect(Math.abs((await box(chat(page))).width - width)).toBeLessThan(4)
        }).toPass({ intervals: [100] })
        await resize(450)
        expect((await box(group(page, 1))).y).toBe((await box(group(page, 0))).y + 16)
        await expect(part(page, 'model')).toHaveText(model)
        await shot(page, info.outputPath('split'))

        // A low pane is no phone with its keyboard open.
        await page.setViewportSize({ width: page.viewportSize()!.width, height: 440 })
        expect((await box(chat(page))).height).toBeLessThan(430)
        await expect(part(page, 'mode')).toBeVisible()

        // With no room for its last letters the branch goes, and the folder is whole.
        await resize(provider === 'claude' ? 350 : 380)
        const seen = async (name: string) => {
          const [inner, outer] = [await box(part(page, name)), await box(bar(page).locator('.chat-status-place'))]
          return inner.y < outer.y + outer.height
        }
        expect(await seen('branch')).toBe(false)
        expect(await seen('folder')).toBe(true)
        if (provider === 'claude') {
          const top = await composerTop(page)
          session.hook('UserPromptSubmit', 'A')
          session.stopWith('A', 'shell', 'monitor', 'subagent', 'subagent')
          await expect(part(page, 'background')).toHaveText('1 shell, 1 monitor, 2 agents')
          const [mode, background, bounds] = [await box(part(page, 'mode')), await box(part(page, 'background')), await box(bar(page))]
          expect(background.x).toBeGreaterThan(mode.x + mode.width)
          expect(background.x + background.width).toBeLessThanOrEqual(bounds.x + bounds.width - 12)
          await expect(part(page, 'mode')).toHaveText(bypass)
          expect(await composerTop(page)).toBe(top)
        }
        await shot(page, info.outputPath('narrow'))
      })

      test('with the keyboard of a phone open, only the first row is there', async ({ page }) => {
        test.skip(!isPhone, 'a phone')
        session.cwd = checkout(project, 'chat-ux', 'task/chat-ux').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...MODEL[provider].answer, bypass: true })
        await open(page)
        await expect(part(page, 'mode')).toBeVisible()
        await page.setViewportSize({ width: 390, height: 500 })
        await expect(part(page, 'mode')).toBeHidden()
        await expect(part(page, 'folder')).toBeVisible()
        expect((await box(bar(page))).height).toBe(16)
      })
    })
  }
}
