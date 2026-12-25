// Pictures of the complete UI, light and dark, on three sizes. SHOTS=<folder> says where they go,
// SHOTS_SKIN=<id> takes a theme of src/skins in place of Solarized.
// It is no test: a step that fails is reported and the other pictures are still made.
import { test, type Browser, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { activityPanel, openFileViaSearch, waitForAppReady } from '../helpers/workspace'
import { buildWorld, type World } from './world'

const OUT = process.env.SHOTS
const SKIN = process.env.SHOTS_SKIN
const SKIN_ENTRY = SKIN ? JSON.stringify({ id: SKIN, css: readFileSync(new URL(`../../../src/skins/${SKIN}/skin.css`, import.meta.url), 'utf8') }) : null
const ONLY = process.env.SHOTS_ONLY?.split(',')
test.skip(!OUT, 'makes pictures only when SHOTS names a folder')
test.describe.configure({ retries: 0, timeout: 300_000 })

const SIZES = {
  desk: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
} as const
type Size = keyof typeof SIZES
type Theme = 'light' | 'dark'

const reset = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const USAGE = [
  { provider: 'claude', plan: 'max', checkedAt: new Date().toISOString(), windows: [
    { window: 'session', percent: 34, resetsAt: reset(3.2) }, { window: 'weekly', percent: 78, resetsAt: reset(52) }, { window: 'weekly', scope: 'Fable', percent: 93, resetsAt: reset(52) }] },
  { provider: 'codex', plan: 'pro', checkedAt: new Date().toISOString(), windows: [{ window: '7d', percent: 41, resetsAt: reset(90) }] },
]
const ACCOUNTS = [
  { provider: 'claude', live: { email: 'one@example.com', profile: 'one@example.com' }, accounts: [{ name: 'one@example.com', active: true }, { name: 'two@example.com', active: false }] },
  { provider: 'codex', live: { email: 'one@example.com', profile: 'one@example.com' }, accounts: [{ name: 'one@example.com', active: true }] },
]
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

async function open(browser: Browser, baseURL: string, size: Size, theme: Theme, view: 'chat' | 'terminal'): Promise<Page> {
  const context = await browser.newContext({ ...SIZES[size], baseURL })
  await context.addInitScript(([theme, view, skin]) => {
    if (skin && !localStorage.getItem('yaco-skin')) localStorage.setItem('yaco-skin', skin)
    if (!localStorage.getItem('yaco-theme')) localStorage.setItem('yaco-theme', theme)
    if (!localStorage.getItem('yaco-agent-view')) localStorage.setItem('yaco-agent-view', view)
    if (!localStorage.getItem('yaco-ui-state')) localStorage.setItem('yaco-ui-state', JSON.stringify({ project: 'lumen-web' }))
  }, [theme, view, SKIN_ENTRY] as const)
  await context.route(/\/api\/usage(\/refresh)?$/, route => route.fulfill(json(USAGE)))
  await context.route(/\/api\/accounts$/, route => route.fulfill(json(ACCOUNTS)))
  const page = await context.newPage()
  page.setDefaultTimeout(7_000)
  await page.goto('/')
  await waitForAppReady(page)
  await page.getByText('lead-checkout', { exact: true }).first().waitFor()
  await page.waitForTimeout(700)
  return page
}

let world: World
test.beforeAll(async ({ request }) => {
  mkdirSync(OUT!, { recursive: true })
  world = await buildWorld(request)
})
test.afterAll(async () => { await world?.dispose() })

function shooter(page: Page, size: Size, theme: Theme) {
  return async (name: string, steps?: () => Promise<unknown>) => {
    if (ONLY && !ONLY.includes(name)) { if (steps) await steps().catch(() => undefined); return }
    try {
      await steps?.()
      await page.waitForTimeout(450)
    } catch (error) {
      console.log(`FAILED ${name}-${size}-${theme}: ${String(error).split('\n')[0]}`)
    }
    await page.screenshot({ path: join(OUT!, `${name}-${size}-${theme}.png`) })
  }
}

/** The contrast of each visible text with what is really behind it (WCAG 2.2). */
async function contrast(page: Page, name: string): Promise<void> {
  const result = await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (css: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = css; context.fillRect(0, 0, 1, 1); const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255] }
    const over = (top: number[], under: number[]) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1)
    const light = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let all = 0, low = 0, worst = 99
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement!
      if (!node.textContent!.trim() || element.closest('svg, script, style') || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      const layers: number[][] = []
      for (let e: Element | null = element; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break }
      const back = layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1])
      const [a, b] = [light(over(rgba(getComputedStyle(element).color), back)), light(back)].sort((x, y) => y - x)
      const ratio = (a + 0.05) / (b + 0.05)
      all++; if (ratio < 4.5) low++; worst = Math.min(worst, ratio)
    }
    return { all, low, worst: Math.round(worst * 100) / 100 }
  })
  console.log(`CONTRAST ${name} ${JSON.stringify(result)}`)
}

async function desktop(browser: Browser, baseURL: string, size: Size, theme: Theme): Promise<void> {
  const page = await open(browser, baseURL, size, theme, 'chat')
  const shot = shooter(page, size, theme)
  const row = (name: string) => activityPanel(page).getByText(name, { exact: true }).first()
  const escape = () => page.keyboard.press('Escape')
  await shot('empty')
  if (size === 'desk') await shot('toast', () => row('w-cart-totals').click())
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  await shot('chat', () => row('w-cart-totals').click())
  await contrast(page, `chat-${size}-${theme}`)
  console.log(`HEIGHT sessions-${size}-${theme} ${await activityPanel(page).locator('[aria-live="polite"]').evaluate((list) => {
    const range = document.createRange()
    range.selectNodeContents(list)
    return Math.round(range.getBoundingClientRect().height)
  })}`)
  await shot('permission', async () => { await row('migrate-node-24').click(); await page.waitForTimeout(1200) })
  if (size === 'wide') {
    // Chat beside terminal beside editor: the working day of this user.
    await shot('three', async () => {
      await openFileViaSearch(page, 'CartTotals.tsx')
      await row('w-cart-totals').click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Open beside' }).click()
    })
    await page.context().close()
    return
  }
  await shot('editor', async () => { await openFileViaSearch(page, 'CartTotals.tsx') })
  await shot('diff', async () => { await page.locator('[role="navigation"][aria-label="Sidebar"]').getByText('checkout-design.md').last().click() })
  await shot('markdown', async () => { await openFileViaSearch(page, 'README.md') })
  await shot('tasks', async () => { await page.keyboard.press('Meta+Shift+t'); await page.waitForTimeout(900) })
  await shot('task-detail', async () => { await page.locator('[data-task-id="address-form"]').first().click() })
  await escape()
  await shot('notifications', () => page.getByRole('button', { name: 'Notifications', exact: true }).first().click())
  await escape()
  await shot('usage', () => page.getByRole('button', { name: /Show usage details/ }).click())
  await escape()
  await shot('themes', () => page.getByRole('button', { name: 'Theme colors' }).click())
  await escape()
  await shot('schedules', () => page.getByRole('button', { name: 'Schedules', exact: true }).click())
  await shot('schedule-form', () => page.getByRole('button', { name: 'New schedule' }).click())
  await escape(); await escape()
  await shot('search', async () => { await page.keyboard.press('Meta+p'); await page.getByPlaceholder('Search files...').fill('cart') })
  await escape()
  await shot('confirm', async () => {
    await page.locator('[role="treeitem"]').getByText('package.json').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete' }).click()
  })
  await escape()
  await shot('text-search', async () => { await page.keyboard.press('Meta+Shift+f'); await page.keyboard.type('shipping'); await page.waitForTimeout(700) })
  await escape()
  await shot('row-menu', () => row('docs-refresh').click({ button: 'right' }))
  await page.context().close()
}

/** The chat of one agent and the terminal of another: two pages, because one view is for all panes. */
async function terminal(browser: Browser, baseURL: string, theme: Theme): Promise<void> {
  const page = await open(browser, baseURL, 'desk', theme, 'terminal')
  const shot = shooter(page, 'desk', theme)
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  for (const [name, session] of [['terminal', 'w-search-index'], ['terminal-claude', 'release-notes']]) {
    await shot(name, async () => {
      await activityPanel(page).getByText(session, { exact: true }).first().click()
      await page.waitForTimeout(900)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(500)
    })
  }
  // The first load without an answer, and with an error.
  await page.route(/\/api\/(sessions|files|git|attention)/, () => undefined)
  await shot('loading', async () => { await page.reload(); await page.waitForTimeout(1500) })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.route(/\/api\//, route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no"}' }))
  await shot('error', async () => { await page.reload(); await page.waitForTimeout(1500) })
  await page.context().close()
}

async function phone(browser: Browser, baseURL: string, theme: Theme): Promise<void> {
  const page = await open(browser, baseURL, 'phone', theme, 'chat')
  const shot = shooter(page, 'phone', theme)
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  const pane = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await shot('browse')
  await shot('sessions', async () => {
    await page.getByRole('button', { name: 'lumen-web section' }).click()
    await page.getByRole('button', { name: 'Changes section' }).click()
  })
  await contrast(page, `sessions-phone-${theme}`)
  await shot('chat', () => page.getByText('w-cart-totals', { exact: true }).first().click())
  await shot('permission', async () => { await pane('Browse'); await page.getByText('migrate-node-24', { exact: true }).first().click(); await page.waitForTimeout(1200) })
  await shot('tasks', async () => { await pane('Tasks'); await page.waitForTimeout(900) })
  await shot('task-filter', () => page.getByRole('button', { name: 'Filter', exact: true }).click())
  await shot('editor', () => pane('Editor'))
  await shot('notifications', () => page.getByRole('button', { name: 'Notifications', exact: true }).first().click())
  await escape()
  await shot('themes', () => page.getByRole('button', { name: 'Theme colors' }).click())
  await page.context().close()
}

test('pictures', async ({ browser, baseURL }) => {
  const runs: (() => Promise<void>)[] = []
  for (const theme of ['light', 'dark'] as const) {
    runs.push(() => desktop(browser, baseURL!, 'desk', theme), () => desktop(browser, baseURL!, 'wide', theme), () => terminal(browser, baseURL!, theme), () => phone(browser, baseURL!, theme))
  }
  // Three at a time: a quiet machine and pictures without a half-drawn state.
  const next = async (): Promise<void> => { for (let run = runs.shift(); run; run = runs.shift()) await run().catch(error => console.log(`RUN FAILED ${String(error).split('\n').slice(0, 3).join(' ')}`)) }
  await Promise.all([next(), next(), next()])
})
