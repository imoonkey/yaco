import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The row below the composer: the model and what is left of its context, from the log of
// the agent to the screen. Each flow runs for both providers and both sizes.

const chat = (page: Page) => page.getByTestId('chat-view')
const row = (page: Page) => page.getByTestId('chat-context')
const boxTop = async (page: Page) => (await page.locator('.chat-composer').boundingBox())!.y

const MODEL = {
  claude: {
    answer: { model: 'claude-opus-5-6', effort: 'medium', used: 410_000, window: 1_000_000 }, shown: 'Opus 5.6 medium · 59% left (1M)',
    next: { model: 'claude-fable-5-2', effort: 'high', used: 850_000, window: 1_000_000 }, nextShown: 'Fable 5.2 high · 15% left (1M)',
    compactShown: 'Fable 5.2 high',
  },
  codex: {
    answer: { model: 'gpt-6.3-astra', effort: 'medium', used: 81_196, window: 380_000 }, shown: 'gpt-6.3-astra medium · 81% left (380k)',
    next: { model: 'gpt-7', effort: 'high', used: 350_000, window: 380_000 }, nextShown: 'gpt-7 high · 8% left (380k)',
    compactShown: 'gpt-7 high · 97% left (380k)',
  },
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
        await expect(chat(page).getByText('Hello agent')).toBeVisible()
      }

      test('follows the log, and the composer never moves', async ({ page }, info) => {
        const { answer, shown, next, nextShown, compactShown } = MODEL[provider]
        session.write('user', 'Hello agent')
        await open(page)
        await expect(row(page)).toHaveText('')
        const top = await boxTop(page)

        session.write('answer', 'First answer', answer)
        await expect(row(page)).toHaveText(shown)
        const quiet = await row(page).evaluate(el => getComputedStyle(el.querySelector('span')!).color)
        await page.screenshot({ path: info.outputPath('row.png') })
        // An event with no numbers takes nothing away.
        session.write('run', 'ls', 'a file')
        await expect(page.getByTestId('chat-tool-group')).toBeVisible()
        await expect(row(page)).toHaveText(shown)

        // One small line, all of it on the screen, below the composer.
        const line = (await row(page).boundingBox())!
        const composer = (await page.locator('.chat-composer').boundingBox())!
        expect(line.height).toBe(16)
        expect(line.y).toBeGreaterThanOrEqual(composer.y + composer.height)
        const view = (await chat(page).boundingBox())!
        const bottom = view.y + view.height
        expect(line.y + line.height).toBeLessThanOrEqual(bottom)
        if (phone) {
          // On the foot itself: the keyboard hook clears the property of the root. An open
          // keyboard sets 0, and a home indicator takes the last 13 px.
          const under = (inset: string) => row(page).evaluate((el, value) => {
            const foot = el.parentElement!
            foot.style.setProperty('--kb-safe-bottom', value)
            const gap = foot.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom
            const all = foot.getBoundingClientRect().bottom - document.querySelector('.chat-composer')!.getBoundingClientRect().bottom
            foot.style.removeProperty('--kb-safe-bottom')
            return { gap, all }
          }, inset)
          expect((await under('0px')).all).toBeLessThanOrEqual(24)
          expect((await under('34px')).gap).toBeGreaterThan(13)
        } else expect(bottom - (composer.y + composer.height)).toBeLessThanOrEqual(28)

        session.write('answer', 'Second answer', next)
        await expect(row(page)).toHaveText(nextShown)
        expect(await row(page).evaluate(el => getComputedStyle(el.querySelector('span')!).color)).not.toBe(quiet)
        session.write('compacted', 21_881, 380_000)
        await expect(row(page)).toHaveText(compactShown)

        // The agent works: that row is above the composer, and this one stays below it.
        session.hook('UserPromptSubmit', 'A')
        session.run('A', 'npm test')
        const working = page.getByTestId('chat-working')
        await expect(working).toContainText('npm test')
        await page.screenshot({ path: info.outputPath('working.png') })
        const composerTop = await boxTop(page)
        const above = (await working.boundingBox())!
        expect(above.y + above.height).toBeLessThanOrEqual(composerTop)
        expect((await row(page).boundingBox())!.y).toBeGreaterThan(composerTop)
        expect(composerTop).toBe(top)
      })

      test('a long name is cut on its line, and a reload finds a number from before the page', async ({ page }) => {
        const model = `a-model-with-${'a-very-long-name-'.repeat(20)}`
        session.write('user', 'Old prompt')
        session.write('answer', 'Old answer', { ...MODEL[provider].answer, model })
        for (let n = 0; n < 80; n++) session.write('user', `Prompt ${n}`)
        session.write('user', 'Hello agent')
        await open(page)
        await expect(row(page)).toHaveText(`${model} medium · ${MODEL[provider].shown.split(' · ')[1]}`)
        const line = (await row(page).boundingBox())!
        expect(line.height).toBe(16)
        expect(await row(page).evaluate(el => {
          const { whiteSpace, overflowX, textOverflow } = getComputedStyle(el)
          return { cut: el.scrollWidth > el.clientWidth, whiteSpace, overflowX, textOverflow }
        })).toEqual({ cut: true, whiteSpace: 'nowrap', overflowX: 'hidden', textOverflow: 'ellipsis' })
        expect(line.x + line.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      })
    })
  }
}
