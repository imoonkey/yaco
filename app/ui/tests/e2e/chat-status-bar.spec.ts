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

/** Folder and context, and below them (or beside) model and mode; each row from edge to edge. */
async function rowsAre(page: Page, two: boolean): Promise<void> {
  const [folder, context, model, mode, bounds] = await Promise.all([
    ...['folder', 'context', 'model', 'mode'].map(name => box(part(page, name))), box(bar(page)),
  ])
  // An inline box and a flex item of one line differ by a pixel.
  expect(Math.abs(context.y - folder.y)).toBeLessThanOrEqual(1)
  expect(model.y).toBe(context.y + (two ? 16 : 0))
  expect(mode.y).toBe(model.y)
  expect(folder.x).toBeCloseTo(bounds.x + 13, 0)
  if (two) {
    expect(model.x).toBeCloseTo(folder.x, 0)
    expect(context.x + context.width).toBeCloseTo(bounds.x + bounds.width - 13, 0)
  } else expect([folder.x, model.x, context.x, mode.x]).toEqual([folder.x, model.x, context.x, mode.x].sort((a, b) => a - b))
}

/** All that is on the screen is inside of the bar, and no two parts of a row meet. */
async function nothingIsCut(page: Page): Promise<void> {
  const bounds = await box(bar(page))
  const parts = await bar(page).locator('[data-part]').all()
  const boxes = await Promise.all(parts.map(locator => box(locator)))
  for (const [i, { x, y, width }] of boxes.entries()) {
    expect(x + width).toBeLessThanOrEqual(bounds.x + bounds.width - 12)
    for (const other of boxes.slice(i + 1)) if (Math.abs(other.y - y) < 8) expect(Math.max(x, other.x)).toBeGreaterThanOrEqual(Math.min(x + width, other.x + other.width) - 0.5)
  }
}

const FULL = '2 shells, 1 monitor, 2 agents'
/** The texts of a row on the narrow panes, for a session with that much background work. */
const allKinds = (session: FakeSession): void => {
  session.hook('UserPromptSubmit', 'A')
  session.stopWith('A', 'shell', 'shell', 'monitor', 'subagent', 'subagent')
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
        await rowsAre(page, isPhone)
        const composer = await box(page.locator('.chat-composer'))
        const bounds = await box(bar(page))
        expect(bounds.height).toBe(isPhone ? 32 : 16)
        expect(bounds.y).toBeGreaterThanOrEqual(composer.y + composer.height)
        const view = await box(chat(page))
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(view.y + view.height)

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

      test('a long place is cut, the branch at its start, and nothing else', async ({ page }, info) => {
        const { answer, model, left, bypass } = MODEL[provider]
        const long = checkout(project, 'a-folder-with-a-very-long-name', 'task/a-branch-with-a-very-long-name-that-ends-in-its-task')
        session.cwd = long.cwd
        session.write('answer', 'Old answer', { ...answer, bypass: true })
        for (let n = 0; n < 80; n++) session.write('user', `Prompt ${n}`)
        session.write('user', 'Hello agent')
        await open(page)
        await expect(part(page, 'folder')).toHaveText('a-folder-with-a-very-long-name')
        if (isPhone) await expect(part(page, 'branch')).toHaveCount(0)
        else await expect(part(page, 'branch')).toHaveText(/^\(….*in-its-task\)$/)
        await expect(part(page, 'model')).toHaveText(model)
        await expect(part(page, 'context')).toHaveText(left)
        await expect(part(page, 'mode')).toHaveText(bypass)
        await nothingIsCut(page)
        await shot(page, info.outputPath('long'))
      })

      test('a folder with wide letters does not push the context away', async ({ page }) => {
        session.cwd = checkout(project, '一个名字很长的文件夹用来检查状态栏的宽度', 'main').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...MODEL[provider].answer, bypass: true })
        await open(page)
        await expect(part(page, 'context')).toHaveText(MODEL[provider].left)
        const [context, place, bounds] = [await box(part(page, 'context')), await box(bar(page).locator('.chat-status-place')), await box(bar(page))]
        expect(context.x + context.width).toBeLessThanOrEqual(bounds.x + bounds.width - 12)
        expect(place.x + place.width).toBeLessThanOrEqual(context.x)
      })

      test('much background work takes the place of the effort, and is never cut in a count', async ({ page }, info) => {
        test.skip(provider === 'codex', 'Codex tells of none')
        const { answer, bypass } = MODEL[provider]
        session.cwd = checkout(project, 'chat-ux', 'task/chat-ux').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...answer, bypass: true })
        await open(page)
        await expect(part(page, 'model')).toHaveText('Opus 5.6 medium')
        const top = await composerTop(page)
        allKinds(session)
        await expect(part(page, 'background')).toHaveText(isPhone ? /^5 (background )?tasks$/ : FULL)
        await expect(part(page, 'model')).toHaveText(isPhone ? 'Opus 5.6' : 'Opus 5.6 medium')
        await expect(part(page, 'mode')).toHaveText(bypass)
        if (isPhone) await expect(part(page, 'background')).toHaveAttribute('title', FULL)
        await nothingIsCut(page)
        await shot(page, info.outputPath('tasks'))
        expect(await composerTop(page)).toBe(top)
      })

      test('a split pane has two rows, and follows its width', async ({ page }, info) => {
        test.skip(isPhone, 'a desktop')
        const { answer, model, bypass } = MODEL[provider]
        session.cwd = checkout(project, 'chat-ux', 'task/chat-ux').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...answer, bypass: true })
        await open(page)
        await expect(part(page, 'mode')).toHaveText(bypass)
        await page.locator('[data-group-id="group:1"] [data-testid="split-group-right"]').click()
        await expect.poll(async () => (await box(chat(page))).width).toBeLessThan(600)
        const resize = (width: number) => expect(async () => {
          const now = (await box(chat(page))).width
          if (Math.abs(now - width) < 4) return
          await page.setViewportSize({ width: Math.round(page.viewportSize()!.width + width - now), height: 800 })
          expect(Math.abs((await box(chat(page))).width - width)).toBeLessThan(4)
        }).toPass({ intervals: [100] })
        await resize(450)
        await rowsAre(page, true)
        await expect(part(page, 'model')).toHaveText(model)
        await expect(part(page, 'branch')).toHaveText('(task/chat-ux)')
        await shot(page, info.outputPath('split'))
        // A low pane is no phone with its keyboard open.
        await page.setViewportSize({ width: page.viewportSize()!.width, height: 440 })
        expect((await box(chat(page))).height).toBeLessThan(430)
        await expect(part(page, 'mode')).toBeVisible()

        const top = await composerTop(page)
        if (provider === 'claude') {
          allKinds(session)
          await expect(part(page, 'background')).toHaveText('5 background tasks')
          await nothingIsCut(page)
          expect(await composerTop(page)).toBe(top)
          await page.setViewportSize({ width: page.viewportSize()!.width, height: 800 })
          await shot(page, info.outputPath('split-tasks'))
        }
        await resize(330)
        if (provider === 'claude') await expect(part(page, 'background')).toHaveText('5 tasks')
        await expect(part(page, 'mode')).toHaveText(bypass)
        await expect(part(page, 'folder')).toHaveText('chat-ux')
        await nothingIsCut(page)
        await shot(page, info.outputPath('narrow'))
      })

      test('with the keyboard of a phone open, the bar is not there, and it comes back', async ({ page }) => {
        test.skip(!isPhone, 'a phone')
        session.cwd = checkout(project, 'chat-ux', 'task/chat-ux').cwd
        session.write('user', 'Hello agent')
        session.write('answer', 'First answer', { ...MODEL[provider].answer, bypass: true })
        await open(page)
        await expect(part(page, 'mode')).toBeVisible()
        await page.setViewportSize({ width: 390, height: 500 })
        await expect(bar(page)).toBeHidden()
        await expect(chat(page).getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 })
        await page.setViewportSize({ width: 390, height: 844 })
        await expect(part(page, 'folder')).toBeVisible()
        await expect(part(page, 'mode')).toBeVisible()
      })
    })
  }
}
