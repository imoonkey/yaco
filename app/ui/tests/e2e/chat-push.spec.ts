import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// New log content of an idle session, which polls each 4 s: the server signals it, so
// it is on screen in 300 ms. Without the signal the poll still brings it.

const SAMPLES = 40
const POLL_MS = 4000

const chat = (page: Page) => page.getByTestId('chat-view')

/** Notes when a text `mark-<n>` was first drawn in view, in ms of the clock that Node has too. */
async function noteMarks(page: Page): Promise<(n: number) => Promise<number>> {
  await page.evaluate(() => {
    const shown: Record<string, number> = {}
    ;(window as unknown as { shown: typeof shown }).shown = shown
    const inView = (mark: string) => {
      const scroller = document.querySelector('[data-testid="chat-scroller"]')!
      const view = scroller.getBoundingClientRect()
      const row = [...scroller.querySelectorAll('p')].find(p => p.textContent === mark)?.getBoundingClientRect()
      return !!row && row.height > 0 && row.top >= Math.max(view.top, 0) && row.bottom <= Math.min(view.bottom, innerHeight)
    }
    new MutationObserver(() => {
      for (const [mark] of document.body.textContent!.matchAll(/mark-\d+(?!\d)/g)) {
        if (mark in shown) continue
        shown[mark] = 0
        // The frame after one that has it in view: that one was drawn.
        const look = () => requestAnimationFrame(() => {
          if (inView(mark)) requestAnimationFrame(() => { shown[mark] = performance.timeOrigin + performance.now() })
          else look()
        })
        look()
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return async (n) => {
    const at = await page.waitForFunction(mark => (window as unknown as { shown: Record<string, number> }).shown[mark], `mark-${n}`)
    return await at.jsonValue() as number
  }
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
        session.write('assistant', 'Hello from the log')
        await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
      })
      test.afterEach(async () => {
        try { session.dispose() } finally { await project.dispose() }
      })

      const open = async (page: Page) => {
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await (phone ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
        await expect(chat(page).getByText('Hello from the log')).toBeVisible()
      }

      test('an append is on screen in 300 ms (p95), also in the log after a /clear', async ({ page }) => {
        await open(page)
        const shownAt = await noteMarks(page)
        const delays: number[] = []
        for (let n = 0; n < SAMPLES; n++) {
          if (n === SAMPLES / 2) {
            session.clear()
            session.write('assistant', 'A fresh start')
            await expect(chat(page).getByText('A fresh start')).toBeVisible()
          }
          await page.waitForTimeout(100 + (n * 37) % 150)
          const written = Date.now()
          session.write('assistant', `mark-${n}`)
          delays.push(await shownAt(n) - written)
        }
        delays.sort((a, b) => a - b)
        const at = (part: number) => delays[Math.ceil(delays.length * part) - 1]!
        const result = `p50 ${at(0.5).toFixed()} ms, p95 ${at(0.95).toFixed()} ms, max ${at(1).toFixed()} ms`
        console.log(`append to screen, ${provider}, ${phone ? 'phone' : 'desktop'}: ${result}`)
        expect(at(0.95), result).toBeLessThanOrEqual(300)
      })

      test('the watch on the log ends after the chat closes, and after its tab does', async ({ page, context }) => {
        test.skip(process.platform !== 'linux', 'reads /proc')
        await open(page)
        await expect.poll(() => session.watches()).toBe(1)
        await page.waitForTimeout(12_000) // Longer than a lease: the polls renew it.
        expect(session.watches()).toBe(1)
        await page.getByRole('button', { name: 'Show terminal', exact: true }).click()
        await expect.poll(() => session.watches(), { timeout: 15_000 }).toBe(0)
        await page.getByRole('button', { name: 'Show chat', exact: true }).click()
        await expect.poll(() => session.watches()).toBe(1)
        await context.close()
        await expect.poll(() => session.watches(), { timeout: 15_000 }).toBe(0)
      })

      test('without the signal the poll brings it', async ({ page }) => {
        await page.routeWebSocket('**/ws/notifications', socket => { void socket.close() })
        await open(page)
        session.write('assistant', 'Slow but here')
        await expect(chat(page).getByText('Slow but here')).toBeVisible({ timeout: POLL_MS + 1500 })
      })
    })
  }
}
