import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import {
  activityPanel, createFixtureProject, sectionHeader, selectProject, waitForAppReady, type FixtureProject,
} from './helpers/workspace'

// The pickers and the prompt history of the chat composer. The skills and files are
// real files in the folder of the session, read by the real server.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
type Device = keyof typeof DEVICES

const chat = (page: Page) => page.getByTestId('chat-view')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const list = (page: Page) => chat(page).getByRole('listbox')
const option = (page: Page, name: string) => list(page).getByRole('option').filter({ has: page.locator('.chat-picker-name', { hasText: new RegExp(`^${name}$`) }) })
const sentTexts = (page: Page) => page.getByTestId('chat-scroller').locator('[data-chat-kind="user"]')

const SKILLS: Record<Provider, string> = { claude: '.claude/skills', codex: '.agents/skills' }
const TOKENS: Record<Provider, { skill: string; file: string }> = {
  claude: { skill: '/zz-review', file: '@"notes/my plan.md"' },
  codex: { skill: '$zz-review', file: '"notes/my plan.md"' },
}

async function openChat(page: Page, project: FixtureProject, session: string, device: Device): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  // The input reads it when it takes the focus: on desktop as soon as it is enabled.
  const catalog = page.waitForResponse('**/composer')
  await selectProject(page, project.name)
  await expect(sectionHeader(page, 'Sessions')).toBeVisible()
  await (device === 'phone' ? page : activityPanel(page)).getByText(session, { exact: true }).first().click()
  if (device === 'desktop') await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await expect(composer(page)).toBeEnabled()
  await (device === 'phone' ? composer(page).tap() : composer(page).click())
  await catalog
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use(DEVICES[device])
      let project: FixtureProject
      let session: FakeSession

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        const skill = join(project.path, SKILLS[provider], 'zz-review')
        mkdirSync(skill, { recursive: true })
        writeFileSync(join(skill, 'SKILL.md'), '---\nname: zz-review\ndescription: Look at the whole diff\n---\n')
        mkdirSync(join(project.path, SKILLS[provider], 'zz-HOME'))
        writeFileSync(join(project.path, SKILLS[provider], 'zz-HOME', 'SKILL.md'), '---\ndescription: A name like a variable\n---\n')
        mkdirSync(join(project.path, 'notes'))
        writeFileSync(join(project.path, 'notes', 'my plan.md'), 'plan')
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('a skill and a file go into the draft as the agent takes them, and are sent', async ({ page }) => {
        await openChat(page, project, session.name, device)
        const choose = async (name: string) => {
          if (device === 'phone') await option(page, name).tap()
          else {
            await expect(option(page, name)).toHaveAttribute('aria-selected', 'true')
            await page.keyboard.press('Enter')
          }
          await expect(list(page)).toHaveCount(0)
          await expect(composer(page)).toBeFocused()
        }
        await page.keyboard.type('/')
        await expect(option(page, 'compact')).toBeVisible()
        await page.keyboard.type('zz-r')
        await expect(option(page, 'zz-review')).toContainText('Look at the whole diff')
        await expect(option(page, 'zz-review')).toContainText('Skill')
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/skill-${device}-${provider}.png` })
        await choose('zz-review')
        await expect(composer(page)).toHaveValue(`${TOKENS[provider].skill} `)

        await page.keyboard.type('@my')
        await expect(option(page, 'my plan.md')).toBeVisible()
        await choose('my plan.md')
        const text = `${TOKENS[provider].skill} ${TOKENS[provider].file}`
        await expect(composer(page)).toHaveValue(`${text} `)
        await expect(sentTexts(page)).toHaveCount(0)

        if (device === 'phone') await chat(page).getByRole('button', { name: 'Send' }).tap()
        else await page.keyboard.press('Enter')
        await expect(sentTexts(page)).toHaveText([text], { timeout: 15_000 })
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)
      })

      test('$ lists skills in Codex and is plain text in Claude', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await page.keyboard.type('use $')
        if (provider === 'claude') {
          await page.keyboard.type('zz')
          await expect(list(page)).toHaveCount(0)
          return
        }
        await expect(option(page, 'zz-HOME')).toBeAttached()
        await expect(option(page, 'compact')).toHaveCount(0)
        await page.keyboard.type('HOM')
        await expect(option(page, 'zz-HOME')).toBeVisible()
        await page.keyboard.type('E')
        await expect(list(page)).toHaveCount(0)
      })

      test('an IME composition neither chooses nor sends', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await page.keyboard.type('/zz')
        await expect(option(page, 'zz-review')).toBeVisible()
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Input.imeSetComposition', { text: '-re', selectionStart: 3, selectionEnd: 3 })
        await expect(composer(page)).toHaveValue('/zz-re')
        // What a browser sends for the Enter that accepts a candidate.
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 })
        await expect(composer(page)).toHaveValue('/zz-re')
        await cdp.send('Input.insertText', { text: '-re' })
        await expect(composer(page)).toHaveValue('/zz-re')
        await expect(sentTexts(page)).toHaveCount(0)
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)
        await page.keyboard.press('Enter')
        await expect(composer(page)).toHaveValue(`${TOKENS[provider].skill} `)

        // A phone keyboard composes each word, so a tap has to choose meanwhile.
        await page.keyboard.type('@m')
        await expect(option(page, 'my plan.md')).toBeVisible()
        await cdp.send('Input.imeSetComposition', { text: 'y', selectionStart: 1, selectionEnd: 1 })
        await expect(composer(page)).toHaveValue(`${TOKENS[provider].skill} @my`)
        await (device === 'phone' ? option(page, 'my plan.md').tap() : option(page, 'my plan.md').click())
        const chosen = `${TOKENS[provider].skill} ${TOKENS[provider].file} `
        await expect(composer(page)).toHaveValue(chosen)
        await page.keyboard.type('now')
        await expect(composer(page)).toHaveValue(`${chosen}now`)
      })

      test('the list stays above the composer and inside the visible area', async ({ page }) => {
        for (let i = 0; i < 30; i++) {
          const dir = join(project.path, SKILLS[provider], `zz-more-${i}`)
          mkdirSync(dir)
          writeFileSync(join(dir, 'SKILL.md'), '---\ndescription: One of many\n---\n')
        }
        if (device === 'phone') {
          // Headless Chromium has no keyboard: this viewport reports what iOS does.
          await page.addInitScript(() => {
            const ios = Object.assign(new EventTarget(), { height: window.innerHeight, pageTop: 0 })
            Object.defineProperty(window, 'visualViewport', { value: ios })
            delete (Navigator.prototype as { virtualKeyboard?: unknown }).virtualKeyboard
          })
        }
        await openChat(page, project, session.name, device)
        if (device === 'phone') {
          await page.evaluate(() => {
            const ios = window.visualViewport as unknown as EventTarget & { height: number; pageTop: number }
            ios.pageTop = 336
            ios.height = window.innerHeight - 336
            ios.dispatchEvent(new Event('resize'))
          })
        }
        await page.keyboard.type('/zz')
        await expect(list(page)).toBeVisible()
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/long-${device}-${provider}.png` })
        const [view, box, input] = await Promise.all([chat(page).boundingBox(), list(page).boundingBox(), composer(page).boundingBox()])
        const visible = await page.evaluate(() => {
          const { pageTop, height } = window.visualViewport!
          return { top: pageTop, bottom: pageTop + height }
        })
        expect(box!.y).toBeGreaterThanOrEqual(visible.top)
        expect(input!.y + input!.height).toBeLessThanOrEqual(visible.bottom)
        expect(box!.y).toBeGreaterThanOrEqual(view!.y)
        expect(box!.height).toBeLessThanOrEqual(view!.height * 0.45 + 1)
        expect(box!.y + box!.height).toBeLessThanOrEqual(input!.y)
        expect(box!.height).toBeGreaterThan(100)
        if (device === 'desktop') {
          for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown')
          await expect(list(page).getByRole('option', { selected: true })).toBeInViewport({ ratio: 1 })
          await page.keyboard.press('Escape')
          await expect(list(page)).toHaveCount(0)
          await expect(composer(page)).toHaveValue('/zz')
        }
      })

      test('Up brings back the prompts of the session, Down the empty draft', async ({ page }) => {
        test.skip(device === 'phone', 'a phone keyboard has no arrows')
        session.write('user', 'the first prompt')
        session.write('assistant', 'An answer.')
        session.write('user', 'the second prompt')
        await openChat(page, project, session.name, device)
        for (const [key, text] of [
          ['ArrowUp', 'the second prompt'], ['ArrowUp', 'the first prompt'], ['ArrowUp', 'the first prompt'],
          ['ArrowDown', 'the second prompt'], ['ArrowDown', ''],
        ] as const) {
          await page.keyboard.press(key)
          await expect(composer(page)).toHaveValue(text)
        }
        await expect(sentTexts(page)).toHaveCount(2)
      })
    })
  }
}
