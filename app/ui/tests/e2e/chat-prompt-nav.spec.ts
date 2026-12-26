import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device, type Provider } from './helpers/chat'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

// The way back to a prompt of the user: the bar above the messages, its buttons and its list.

const chat = (page: Page) => page.getByTestId('chat-view')
const scroller = (page: Page) => page.getByTestId('chat-scroller')
const toggle = (page: Page) => chat(page).getByRole('button', { name: /^Your prompts/ })
const list = (page: Page) => chat(page).getByRole('group', { name: 'Your prompts' })
const previous = (page: Page) => chat(page).getByRole('button', { name: 'Previous prompt' })
const next = (page: Page) => chat(page).getByRole('button', { name: 'Next prompt' })
const pill = (page: Page) => chat(page).getByRole('button', { name: 'New messages' })

/** From the top of the visible messages. */
const topOf = (page: Page, text: string): Promise<number> => scroller(page).evaluate((el, wanted) => {
  const row = [...el.querySelectorAll('.chat-block')].find(block => block.textContent!.includes(wanted))
  return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : NaN
}, text)
const frames = (page: Page, count = 5): Promise<void> => page.evaluate(async (n) => {
  for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame)
}, count)

async function expectAtTop(page: Page, text: string): Promise<void> {
  await expect(async () => expect(Math.abs(await topOf(page, text) - 8)).toBeLessThanOrEqual(1)).toPass()
  await frames(page)
  expect(Math.abs(await topOf(page, text) - 8)).toBeLessThanOrEqual(1)
}

/** Scroll as the device does it: a swipe, or the wheel. A positive distance reads on. */
async function scrollBy(page: Page, distance: number): Promise<void> {
  const box = (await scroller(page).boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  if (page.viewportSize()!.width > 700) {
    await page.mouse.move(x, y)
    await page.mouse.wheel(0, distance)
  } else {
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [{ x, y: at }] })
    const from = y + distance / 2
    await touch('touchStart', from)
    for (let moved = 1; moved <= 10; moved++) await touch('touchMove', from - (distance * moved) / 10)
    await touch('touchEnd')
  }
  let last = NaN // Momentum.
  await expect.poll(async () => {
    const before = last
    last = await scroller(page).evaluate(el => el.scrollTop)
    return last === before
  }, { intervals: [120] }).toBe(true)
}

/** The notifications of other specs come over the bar of a phone. */
async function open(page: Page, project: FixtureProject, session: FakeSession, device: Device): Promise<void> {
  await openChat(page, project, session, device)
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
}

/** Lines of different length: the real height is far from that of a placeholder. */
const long = (name: string, lines = 30) => Array.from({ length: lines }, (_, i) => `${name} line ${i}`).join('\n\n')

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
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })
      const turn = (n: number, lines?: number) => {
        session.write('user', `ask ${n}.`)
        session.write('assistant', long(`reply ${n}`, lines))
      }

      test('steps from prompt to prompt, and past the newest to the end', async ({ page }) => {
        for (let n = 0; n < 4; n++) turn(n)
        await open(page, project, session, device)
        await expect(toggle(page)).toHaveText('ask 3.')
        await expect(next(page)).toBeDisabled()
        await previous(page).click()
        await expectAtTop(page, 'ask 3.')
        await previous(page).click()
        await expectAtTop(page, 'ask 2.')
        await expect(toggle(page)).toHaveText('ask 2.')
        await scrollBy(page, 200)
        await expect(toggle(page)).toHaveText('ask 2.')
        await previous(page).click()
        await expectAtTop(page, 'ask 2.')
        await next(page).click()
        await expectAtTop(page, 'ask 3.')
        await next(page).click()
        await expect.poll(() => scroller(page).evaluate(el => el.scrollTop)).toBe(0)
        await expect(next(page)).toBeDisabled()
        for (let n = 3; n >= 0; n--) await previous(page).click()
        await expectAtTop(page, 'ask 0.')
        await expect(previous(page)).toBeDisabled()
      })

      test('finds a prompt that is not loaded, and the text holds still while the user reads on', async ({ page }) => {
        for (let n = 0; n < 150; n++) turn(n, 1 + (n * 7) % 20)
        await open(page, project, session, device)
        await toggle(page).click()
        await expect(list(page).getByRole('button', { name: 'ask 149.' })).toBeVisible()
        await expect(list(page).getByRole('button')).toHaveCount(150)
        await expect(list(page).getByRole('status')).toHaveCount(0)
        await list(page).getByRole('button', { name: 'ask 20.' }).click()
        await expect(list(page)).toHaveCount(0)
        await expectAtTop(page, 'ask 20.')

        // Each row moves by what was scrolled, and by nothing else.
        for (let i = 0; i < 6; i++) {
          const read = () => scroller(page).evaluate((el) => {
            const top = el.getBoundingClientRect().top
            return { scrolled: el.scrollTop, rows: [...el.querySelectorAll('.chat-block')].slice(40, 80).map(row => row.getBoundingClientRect().top - top) }
          })
          const before = await read()
          await scrollBy(page, 300)
          const after = await read()
          expect(after.scrolled).toBeGreaterThan(before.scrolled)
          after.rows.forEach((top, n) => expect(Math.abs(before.rows[n]! - (after.scrolled - before.scrolled) - top)).toBeLessThanOrEqual(1))
        }
      })

      test('a chat of thousands of rows draws only those around the reader, who can read on to both ends', async ({ page }) => {
        for (let n = 0; n < 500; n++) turn(n, 1)
        await open(page, project, session, device)
        await toggle(page).click()
        await expect(list(page).getByRole('button')).toHaveCount(500)
        const rows = scroller(page).locator('.chat-block')
        expect(await rows.count()).toBeLessThanOrEqual(300)
        await list(page).getByRole('button', { name: 'ask 100.' }).click()
        await expectAtTop(page, 'ask 100.')
        expect(await rows.count()).toBeLessThanOrEqual(300)

        const last = (await rows.last().textContent())!
        await scroller(page).evaluate((el) => { el.scrollTop = 0 })
        const top = await topOf(page, last)
        await expect(rows.last()).not.toHaveText(last)
        await frames(page)
        expect(Math.abs(await topOf(page, last) - top)).toBeLessThanOrEqual(1)

        await expect(async () => {
          await scroller(page).evaluate((el) => { el.scrollTop = 0 })
          await expect(next(page)).toBeDisabled({ timeout: 200 })
        }).toPass()
        await expect(scroller(page).getByText('reply 499 line 0', { exact: true })).toBeInViewport()

        await toggle(page).click()
        await list(page).getByRole('button', { name: 'ask 100.' }).click()
        await expectAtTop(page, 'ask 100.')
        await chat(page).getByRole('button', { name: 'Newest messages' }).click()
        await expect(scroller(page).getByText('reply 499 line 0', { exact: true })).toBeInViewport()

        await expect(async () => {
          await scroller(page).evaluate((el) => { el.scrollTop = -el.scrollHeight })
          await expect(scroller(page).getByText('ask 0.', { exact: true })).toBeInViewport({ timeout: 200 })
        }).toPass()
        await expect(scroller(page).getByText('Loading earlier messages…')).toHaveCount(0)
      })

      test('a reader far from the end is at the same place after a switch, also when the agent wrote for an hour', async ({ page }) => {
        for (let n = 0; n < 500; n++) turn(n, 1)
        await open(page, project, session, device)
        await toggle(page).click()
        await expect(list(page).getByRole('button')).toHaveCount(500)
        await list(page).getByRole('button', { name: 'ask 100.' }).click()
        await expectAtTop(page, 'ask 100.')
        await scrollBy(page, 200)
        const top = await topOf(page, 'reply 104 line 0')
        const show = (view: 'terminal' | 'chat') => page.getByRole('button', { name: `Show ${view}`, exact: true }).click()
        await show('terminal')
        await expect(chat(page)).toHaveCount(0)
        for (let i = 0; i < 6; i++) session.write('run', 'make', 'x'.repeat(1_000_000))
        turn(500, 1)
        await show('chat')
        await expect(pill(page)).toBeVisible()
        expect(Math.abs(await topOf(page, 'reply 104 line 0') - top)).toBeLessThanOrEqual(1)
      })

      test('the button reads back to the prompt of a turn that is longer than a page', async ({ page }) => {
        turn(0)
        session.write('user', 'the long one')
        for (let n = 0; n < 90; n++) session.write('assistant', `step ${n}`)
        await open(page, project, session, device)
        await expect(scroller(page).getByText('step 89', { exact: true })).toBeVisible()
        await expect(toggle(page)).toHaveText('Your prompts')
        await previous(page).click()
        await expectAtTop(page, 'the long one')
        await expect(toggle(page)).toHaveText('the long one')
      })

      test('a message of an agent is no prompt: the way back goes past it', async ({ page }) => {
        turn(0)
        session.write('user', '<yaco-message from="w-login">\nLogin is done.\n</yaco-message>')
        session.write('assistant', 'the agent answers w-login')
        await open(page, project, session, device)
        await expect(toggle(page)).toHaveText('ask 0.')
        await toggle(page).click()
        await expect(list(page).getByRole('button')).toHaveCount(1)
        await page.keyboard.press('Escape')
        await previous(page).click()
        await expectAtTop(page, 'ask 0.')
      })

      test('a scroll while older prompts load drops the jump', async ({ page }) => {
        session.write('user', 'the long one')
        for (let n = 0; n < 200; n++) session.write('assistant', long(`step ${n}`, 4))
        let release = () => {}
        const held = new Promise<void>((resolve) => { release = resolve })
        await page.route(/\/chat\?.*large=1/, async (route) => { await held; await route.continue().catch(() => {}) })
        await open(page, project, session, device)
        await expect(scroller(page).getByText('step 199 line 3', { exact: true })).toBeVisible()
        await previous(page).click()
        await expect(previous(page)).toHaveAttribute('aria-busy', 'true')
        await scrollBy(page, -300)
        await expect(previous(page)).toHaveAttribute('aria-busy', 'false')
        const at = await scroller(page).evaluate(el => el.scrollTop)
        release()
        await page.waitForTimeout(500)
        expect(await scroller(page).evaluate(el => el.scrollTop)).toBe(at)
      })

      test('new output does not move a reader who went to the newest prompt', async ({ page }) => {
        turn(0)
        session.write('user', 'and now?')
        session.write('assistant', 'It starts.')
        session.setStatus('processing')
        await open(page, project, session, device)
        await expect(scroller(page).getByText('It starts.')).toBeVisible()
        await toggle(page).click()
        await list(page).getByRole('button', { name: 'and now?' }).click() // On the last screen: it cannot reach the top.
        await expect(next(page)).toBeEnabled()
        await frames(page)
        const top = await topOf(page, 'and now?')
        session.write('assistant', long('more'))
        await expect(pill(page)).toBeVisible()
        await frames(page)
        expect(Math.abs(await topOf(page, 'and now?') - top)).toBeLessThanOrEqual(1)
        await expect(scroller(page).getByText('It starts.')).toBeInViewport()
        await pill(page).click() // To the first new row, and then to the end.
        await expect(scroller(page).getByText('more line 0', { exact: true })).toBeInViewport()
        await chat(page).getByRole('button', { name: 'Newest messages' }).click()
        await expect(scroller(page).getByText('more line 29', { exact: true })).toBeInViewport()
      })

      test('back at the live end, the way back is that of the visible text again', async ({ page }) => {
        for (let n = 0; n < 3; n++) turn(n, 1)
        session.write('user', 'and now?')
        await open(page, project, session, device)
        await toggle(page).click()
        await list(page).getByRole('button', { name: 'and now?' }).click()
        await next(page).click() // The view is at the end already: nothing scrolls.
        await expect(next(page)).toBeDisabled()
        session.cwd = project.path // With the time of now: it comes under the eyes of the user.
        session.write('assistant', long('the answer', 60))
        await expect(scroller(page).getByText('the answer line 59', { exact: true })).toBeInViewport()
        await previous(page).click()
        await expectAtTop(page, 'and now?')
      })

      test('one tap writes the scroll position one time, a scroll never', async ({ page }) => {
        for (let n = 0; n < 6; n++) turn(n)
        await open(page, project, session, device)
        await expect(toggle(page)).toHaveText('ask 5.')
        await scroller(page).evaluate((el) => {
          const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
          Object.defineProperty(el, 'scrollTop', {
            get: () => native.get!.call(el) as number,
            set: (value: number) => { el.dataset.writes = String(Number(el.dataset.writes ?? 0) + 1); native.set!.call(el, value) },
          })
        })
        const writes = () => scroller(page).evaluate(el => Number(el.dataset.writes ?? 0))
        await scrollBy(page, -500)
        expect(await writes()).toBe(0)
        await previous(page).click()
        await frames(page)
        expect(await writes()).toBe(1)
        await scrollBy(page, 400)
        expect(await writes()).toBe(1)
      })
    })
  }
}
