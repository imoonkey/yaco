// The pictures of the README and of doc/main/app/tour.md, light and dark, from the made-up world.
// README_SHOTS=<folder> says where they go. -> See: doc/dev/app/workflow.md#refreshing-the-screenshots
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireEphemeralHome, activityPanel, mainGroup, openFileViaSearch, sidebar } from '../helpers/workspace'
import { open, type Theme } from './page'
import { buildWorld, type World } from './world'

const OUT = process.env.README_SHOTS!
const CLI = fileURLToPath(new URL('../../../../../cli/bin/yaco.mjs', import.meta.url))
const SHELL = 'shell-1'
/** `yaco agent list` shows only sessions that tmux has. */
const IN_TMUX = ['lead-checkout', 'w-address-form', 'r-cart-review']
test.skip(!OUT, 'makes pictures only when README_SHOTS names a folder')
test.describe.configure({ retries: 0, timeout: 240_000 })

type Box = { x: number; y: number; width: number; height: number }

/** `yaco agent list` and `status`, as they print them for the made-up sessions. */
function cliScreen(root: string): string {
  const yaco = (...args: string[]) => execFileSync(process.execPath, [CLI, 'agent', ...args], {
    cwd: root, encoding: 'utf-8', env: { ...process.env, YACO_HOME: requireEphemeralHome() },
  }).trimEnd()
  const prompt = '\x1b[32mlumen-web\x1b[0m $ '
  return [
    `${prompt}yaco agent list`, yaco('list').split('\n\nHealth')[0]!, '',
    `${prompt}yaco agent status w-address-form`, yaco('status', 'w-address-form').replaceAll(root, '~/lumen-web'), '', prompt,
  ].join('\n').replaceAll('\n', '\r\n')
}

let world: World | undefined
test.beforeAll(async ({ request }) => {
  mkdirSync(OUT, { recursive: true })
  world = await buildWorld(request)
  for (const name of IN_TMUX) execFileSync('tmux', ['new-session', '-d', '-s', name, 'sleep', '600'])
  const screen = join(requireEphemeralHome(), 'cli.txt')
  writeFileSync(screen, cliScreen(world.main.path))
  await request.post('/api/sessions/start', { data: { cwd: world.main.path, provider: 'shell' } })
  execFileSync('tmux', ['respawn-pane', '-k', '-t', `=${SHELL}:`, 'sh', '-c', `stty -echo; while :; do clear; printf %s "$(cat '${screen}') "; read -r _; done`])
  execFileSync('tmux', ['set-option', '-t', SHELL, 'status', 'off'])
})
test.afterAll(async () => {
  if (!world) return // Not on the isolated tmux server: these names can be sessions of the user.
  await world.dispose()
  for (const name of [...IN_TMUX, SHELL]) execFileSync('tmux', ['kill-session', '-t', `=${name}`])
})

const row = (page: Page, name: string) => activityPanel(page).getByText(name, { exact: true }).first()
const file = (name: string, theme: Theme) => join(OUT, `${name}-${theme}.png`)
const box = async (locator: Locator): Promise<Box> => (await locator.boundingBox())!

async function start(browser: Browser, baseURL: string, theme: Theme, view: 'chat' | 'terminal', size: 'desk' | 'phone' = 'desk', video?: string): Promise<Page> {
  const page = await open(browser, baseURL, size, theme, view, video ? { deviceScaleFactor: 1, recordVideo: { dir: video, size: { width: 1440, height: 900 } } } : {})
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  return page
}

async function openTasks(page: Page): Promise<void> {
  await page.keyboard.press('Meta+Shift+t')
  await page.locator('[data-task-id="address-form"]').first().waitFor()
  await page.waitForTimeout(600)
}

async function openBeside(page: Page, name: string): Promise<void> {
  await row(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open beside' }).click()
  await page.waitForTimeout(1200)
}

/** Renders `html` in a page of its own, so that a caption or a phone frame is part of the picture. */
async function compose(browser: Browser, html: string, selector: string, path: string, scale: number): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1700, height: 1300 }, deviceScaleFactor: scale })
  await page.setContent(html)
  await page.locator(selector).screenshot({ path })
  await page.close()
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`

function pictures(theme: Theme, browser: Browser, baseURL: string): Record<string, () => Promise<void>> {
  const [back, title, text, line] = theme === 'light' ? ['#fdf6e3', '#1a7f9c', '#586e75', '#93a1a1'] : ['#002b36', '#2aa198', '#93a1a1', '#586e75']

  return {
    hero: async () => {
      const page = await start(browser, baseURL, theme, 'chat')
      await openTasks(page)
      await openBeside(page, 'w-cart-totals')
      await expect(page.getByText('All 15 tests pass.').first()).toBeVisible()
      const [left, right] = [await box(sidebar(page)), await box(activityPanel(page))]
      const png = await page.screenshot()
      await page.context().close()
      const captions: [number, number, string, string][] = [
        [left.x, left.width, 'Repo', 'Projects, file tree and <b>git changes</b>, with a worktree switcher.'],
        [left.x + left.width + 8, right.x - left.x - left.width - 16, 'Working area', 'Tab groups that you split in any direction: <b>agents as chat or terminal, editors, diffs and the live task graph</b>. Here the plan is beside the agent that works on it.'],
        [right.x, right.width, 'Sessions', 'Each agent, <b>parent → child</b>. Who needs you is on top.'],
      ]
      await compose(browser, `<style>
        body { margin: 0; font: 15px/1.45 "Helvetica Neue", Arial, sans-serif; color: ${text} }
        #hero { position: relative; width: 1440px; padding: 24px 32px 118px; background: ${back} }
        img { display: block; width: 1440px; border-radius: 10px; box-shadow: 0 0 0 1px ${line}66, 0 12px 32px #0003 }
        div div { position: absolute; top: 936px; box-sizing: border-box; padding-top: 16px }
        div div::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 8px; border: 1px solid ${line}; border-top: 0 }
        h4 { margin: 0; font-size: 16px; color: ${title} } p { margin: 0 }
      </style><div id="hero"><img src="${dataUrl(png)}">${captions.map(([x, width, name, body]) => `<div style="left:${x + 32}px;width:${width}px"><h4>${name}</h4><p>${body}</p></div>`).join('')}</div>`, '#hero', file('hero', theme), 2)
    },
    'tasks and gantt': async () => {
      const page = await start(browser, baseURL, theme, 'chat')
      await openTasks(page)
      const area = await box(mainGroup(page))
      const clip = { ...area, height: 640 }
      await page.screenshot({ path: file('tasks', theme), clip })
      await page.getByRole('button', { name: 'Gantt', exact: true }).click()
      await page.waitForTimeout(900)
      await page.screenshot({ path: file('gantt', theme), clip })
      await page.context().close()
    },
    'worktrees, markdown and notifications': async () => {
      const page = await start(browser, baseURL, theme, 'chat')
      await page.getByLabel('Select worktree').click()
      await page.getByRole('listbox', { name: 'Worktrees' }).getByRole('option').nth(2).waitFor()
      await page.waitForTimeout(500)
      await page.screenshot({ path: file('worktrees', theme), clip: { ...await box(sidebar(page)), height: 340 } })
      await page.getByLabel('Hide worktree picker').click()

      await page.getByRole('button', { name: 'Notifications', exact: true }).first().click()
      const panel = page.locator('div.rounded-xl').filter({ has: page.getByText('Notifications', { exact: true }) }).last()
      await panel.waitFor()
      await page.waitForTimeout(500)
      await panel.screenshot({ path: file('notifications', theme) })
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' }) // Its end gives the focus back to the bell.

      await openFileViaSearch(page, 'checkout-design.md')
      await page.getByRole('button', { name: 'Split preview right', exact: true }).click()
      await page.locator('.markdown-preview svg').first().waitFor()
      await page.waitForTimeout(700)
      await page.screenshot({ path: file('markdown', theme), clip: await box(mainGroup(page)) })
      await page.context().close()
    },
    'agent tree': async () => {
      const page = await start(browser, baseURL, theme, 'terminal')
      await row(page, SHELL).click()
      await page.waitForTimeout(1200)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(700)
      const area = await box(mainGroup(page))
      await page.screenshot({ path: file('agent-tree', theme), clip: { ...area, width: 1440 - area.x, height: 640 } })
      await page.context().close()
    },
    phone: async () => {
      const page = await start(browser, baseURL, theme, 'chat', 'phone')
      await page.getByText('w-cart-totals', { exact: true }).first().click()
      await page.waitForTimeout(1200)
      const png = await page.screenshot()
      await page.context().close()
      // GitHub shows the picture on this background.
      const canvas = theme === 'light' ? '#ffffff' : '#0d1117'
      await compose(browser, `<style>
        body { margin: 0; background: ${canvas} }
        #phone { width: 390px; padding: 40px 40px 48px; background: ${canvas} }
        #case { padding: 44px 14px 22px; margin: 0 -14px; border-radius: 52px; background: #1c1e22; box-shadow: 0 0 0 2px #3a3d44, 0 14px 30px #0005; position: relative }
        #case::before { content: ""; position: absolute; top: 20px; left: 50%; width: 64px; height: 6px; margin-left: -32px; border-radius: 3px; background: #3a3d44 }
        img { display: block; width: 390px; border-radius: 30px }
      </style><div id="phone"><div id="case"><img src="${dataUrl(png)}"></div></div>`, '#phone', file('mobile', theme), 2)
    },
    walkthrough: async () => {
      const page = await start(browser, baseURL, theme, 'chat', 'desk', join(OUT, 'video'))
      await page.waitForTimeout(800)
      await openTasks(page)
      await page.waitForTimeout(1500)
      await page.getByRole('button', { name: 'Gantt', exact: true }).click()
      await page.waitForTimeout(2000)
      await page.getByRole('button', { name: 'Stacked', exact: true }).click()
      await page.waitForTimeout(900)
      await openBeside(page, 'w-cart-totals')
      await page.waitForTimeout(1800)
      await row(page, 'migrate-node-24').click()
      await page.waitForTimeout(3000)
      const video = page.video()!
      await page.context().close()
      await video.saveAs(join(OUT, `walkthrough-${theme}.webm`))
    },
  }
}

test('pictures', async ({ browser, baseURL }) => {
  const jobs = (['light', 'dark'] as const).flatMap(theme => Object.entries(pictures(theme, browser, baseURL!)).map(([name, run]) => ({ name: `${name} ${theme}`, run })))
  const failed: string[] = []
  const next = async (): Promise<void> => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { name, run } = job
      await run().catch(error => failed.push(`${name}: ${String(error).split('\n').slice(0, 4).join(' ')}`))
    }
  }
  await Promise.all([next(), next(), next()])
  expect(failed).toEqual([])
})
