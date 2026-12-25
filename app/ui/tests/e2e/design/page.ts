// Opens the page of the made-up world in one size and theme, with made-up quotas.
// SHOTS_SKIN=<id> takes a theme of src/skins in place of Solarized.
import type { Browser, BrowserContextOptions, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { waitForAppReady } from '../helpers/workspace'

const SKIN = process.env.SHOTS_SKIN
const SKIN_ENTRY = SKIN ? JSON.stringify({ id: SKIN, css: readFileSync(new URL(`../../../src/skins/${SKIN}/skin.css`, import.meta.url), 'utf8') }) : null

const SIZES = {
  desk: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
} as const
export type Size = keyof typeof SIZES
export type Theme = 'light' | 'dark'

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

export async function open(browser: Browser, baseURL: string, size: Size, theme: Theme, view: 'chat' | 'terminal', more: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ ...SIZES[size], baseURL, ...more })
  await context.addInitScript(([theme, view, skin]) => {
    // Without a window the browser says `denied`.
    Object.defineProperty(Notification, 'permission', { get: () => 'default' })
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
