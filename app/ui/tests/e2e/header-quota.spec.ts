import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { waitForAppReady } from './helpers/workspace'

// The desktop header: the quota always shows whole, and the strip of the next session takes
// what is left. Each width runs with a wider and a narrower font than the web font, because a
// machine can show its own.

const HOUR = 3_600_000
const reset = (hours: number) => new Date(Date.now() + hours * HOUR + 30_000).toISOString()
const USAGE = [
  { provider: 'claude', plan: 'max', checkedAt: reset(0), windows: [
    { window: 'session', percent: 34, resetsAt: reset(3.8) },
    { window: 'weekly', percent: 78, resetsAt: reset(75) },
    { window: 'weekly', scope: 'Fable', percent: 100, resetsAt: reset(75) },
  ] },
  { provider: 'codex', plan: 'pro', checkedAt: reset(0), windows: [{ window: '7d', percent: 41, resetsAt: reset(99) }] },
]

const item = (sessionName: string, tsMs: number) => ({
  generation: sessionName, type: 'session_blocked', tier: 'action', group: 'needs-you',
  subject: { kind: 'session', project: 'shop', sessionName }, title: 'Has a question',
  message: `Question of ${sessionName}: keep the old address form, or move it to the new page?`,
  tsMs, count: 1, interrupt: false,
})
const snapshot = (...needsYou: ReturnType<typeof item>[]) => ({
  needsYou, ready: [], recent: [], recentDone: [], badgesByProject: {}, badgesBySession: {},
  global: { count: needsYou.length, color: needsYou.length ? 'orange' : null }, nextBefore: null,
})

async function open(page: Page, width: number): Promise<(...items: ReturnType<typeof item>[]) => void> {
  let live: WebSocketRoute | undefined
  await page.setViewportSize({ width, height: 800 })
  await page.routeWebSocket('**/ws/notifications', socket => { live = socket })
  await page.route(/\/api\/projects$/, route => route.fulfill({ json: [] }))
  await page.route(/\/api\/usage$/, route => route.fulfill({ json: USAGE }))
  await page.route(/\/api\/attention\/feed/, route => route.fulfill({ json: snapshot() }))
  await page.goto('/')
  await waitForAppReady(page)
  await expect(page.locator('.usage-quota-metric').first()).toBeAttached()
  await page.waitForLoadState('networkidle') // Voice adds its control when its status comes.
  return (...items) => live!.send(JSON.stringify({ event: 'attention', data: JSON.stringify(snapshot(...items)) }))
}

const FONTS = { web: '', wide: "'DejaVu Sans', Verdana, sans-serif", narrow: "'Liberation Sans Narrow', 'Arial Narrow', sans-serif" }

/** The left and right edge of the quota and of each part after it. */
const edges = (page: Page) => page.locator('span:has(> * > .usage-quota-shell) > *').evaluateAll(
  parts => parts.map(part => { const { left, right } = part.getBoundingClientRect(); return [left, right] }))

test('the strip follows the bell, keeps its text below a pointer, and leaves the focus', async ({ page }) => {
  const push = await open(page, 1440)
  const strip = page.locator('.next-up')
  await expect(strip).toHaveCount(0)

  push(item('w-first', 9), item('w-old', 1))
  await expect(strip).toContainText('w-first')
  await expect(strip).toContainText('1 more')

  await strip.hover()
  push(item('w-old', 1))
  await expect(page.getByRole('button', { name: 'Notifications', exact: true }).locator('..')).toContainText('1')
  await expect(strip).toContainText('w-first')
  await page.mouse.move(5, 400)
  await expect(strip).toContainText('w-old')

  push()
  await expect(strip).toHaveCount(0)
})

for (const [name, font] of Object.entries(FONTS)) {
  test(`the quota shows whole at each width, and nothing moves when the strip comes (${name} font)`, async ({ page }) => {
    const push = await open(page, 800)
    if (font) await page.addStyleTag({ content: `:root { --font-ui: ${font} !important }` })
    for (const width of [800, 1024, 1280, 1399, 1400, 1440, 1728]) {
      await page.setViewportSize({ width, height: 800 })
      push()
      await expect(page.locator('.next-up')).toHaveCount(0)
      const metrics = page.locator('.usage-quota-metric:visible')
      await expect(metrics).toHaveText(width < 1400 ? [/^Fable 100% 3d3h$/, /^Weekly 41% 4d3h$/]
        : [/^Session 34% 3h48m$/, /^Weekly 78% 3d3h$/, /^Fable 100% 3d3h$/, /^Weekly 41% 4d3h$/])
      const fits = await page.locator('.usage-quota-summary').evaluate(rail => rail.scrollWidth <= rail.clientWidth)
      expect(fits, `quota cut at ${width}`).toBe(true)
      const before = await edges(page)
      expect(Math.max(...before.flat()), `header cut at ${width}`).toBeLessThanOrEqual(width)

      await page.getByRole('button', { name: /Show usage details/ }).click()
      const details = (await page.getByRole('region', { name: 'Usage details' }).boundingBox())!
      expect(details.x, `details cut at ${width}`).toBeGreaterThanOrEqual(0)
      expect(details.x + details.width, `details cut at ${width}`).toBeLessThanOrEqual(width)
      await page.keyboard.press('Escape')

      push(item('w-first', 1))
      await expect(page.locator('.next-up')).toHaveCount(1)
      expect(await edges(page), `header moved at ${width}`).toEqual(before)
      // The wide font leaves less than 200 px for the strip at 1024, where it hides.
      if (width >= (name === 'wide' ? 1280 : 1024)) expect((await page.locator('.next-up').boundingBox())!.width, `strip at ${width}`).toBeGreaterThanOrEqual(200)
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/header-${name}-${width}.png`, clip: { x: 0, y: 0, width, height: 44 } })
    }
  })
}
