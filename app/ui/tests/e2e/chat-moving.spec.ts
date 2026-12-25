import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { createFixtureProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// Moving in a chat: back to the end, to the start of an answer, to another session, and over a reload.

const chat = (page: Page) => page.getByTestId('chat-view')
const scroller = (page: Page) => page.getByTestId('chat-scroller')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const arrow = (page: Page) => chat(page).getByRole('button', { name: 'Newest messages' })
const news = (page: Page) => chat(page).getByRole('button', { name: 'New messages' })
const lines = (name: string, count: number) => Array.from({ length: count }, (_, n) => `${name} line ${n}`).join('\n\n')
const topOf = (page: Page, text: string): Promise<number> => scroller(page).evaluate((el, wanted) => {
  const row = [...el.querySelectorAll('.chat-block *')].find(node => node.children.length === 0 && node.textContent === wanted)
  return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : NaN
}, text)
const scrollBy = (page: Page, distance: number) => scroller(page).evaluate((el, by) => { el.scrollTop += by }, distance)

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession
    const extra: FakeSession[] = []

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, 'claude')
    })
    test.afterEach(async () => {
      try { for (const s of [session, ...extra.splice(0)]) s.dispose() } finally { await project.dispose() }
    })

    test('an arrow leads back to the end, and has words when there is something new', async ({ page }) => {
      session.write('user', 'ask')
      session.write('assistant', lines('reply', 60))
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('reply line 59')).toBeInViewport()
      await expect(arrow(page)).toHaveCount(0)
      await scrollBy(page, -600)
      await expect(arrow(page)).toBeVisible()
      await arrow(page).click()
      await expect(scroller(page).getByText('reply line 59')).toBeInViewport()
      await expect(arrow(page)).toHaveCount(0)
      await scrollBy(page, -600)
      session.write('assistant', 'later')
      await expect(news(page)).toBeVisible()
      await expect(arrow(page)).toHaveCount(0)
    })

    test('the way up stops at the start of a long answer, then at its prompt', async ({ page }) => {
      session.write('user', 'first ask')
      session.write('assistant', 'first reply')
      session.write('user', 'second ask')
      for (let n = 0; n < 30; n++) {
        session.write('assistant', `step ${n}`)
        session.write('run', `make ${n}`, 'ok')
      }
      session.write('assistant', lines('reply', 60))
      await openChat(page, project, session, device)
      const up = chat(page).getByRole('button', { name: 'Previous prompt' })
      await up.click()
      await expect(async () => expect(Math.abs(await topOf(page, 'reply line 0') - 8)).toBeLessThanOrEqual(4)).toPass()
      await up.click()
      await expect(scroller(page).getByText('second ask', { exact: true })).toBeInViewport()
      await up.click()
      await expect(scroller(page).getByText('first ask', { exact: true })).toBeInViewport()
    })

    test('the name on a message of an agent opens that session', async ({ page }) => {
      const worker = new FakeSession(project, 'claude')
      extra.push(worker)
      worker.write('assistant', 'the text of the worker')
      worker.setStatus('idle', { createdAt: '2026-12-23T08:00:00.000Z' }) // Before the records of the log.
      const later = new FakeSession(project, 'claude')
      extra.push(later)
      session.write('user', `<yaco-message from="${later.name}">\nFrom one that had this name before.\n</yaco-message>`)
      session.write('user', `<yaco-message from="${worker.name}">\nDone.\n${lines('report', 4)}\n</yaco-message>`)
      await openChat(page, project, session, device)
      await chat(page).getByRole('button', { name: `${worker.name} Done.` }).click({ position: { x: 5, y: 5 } })
      await expect(chat(page).getByText('report line 3')).toBeVisible()
      await expect(chat(page).getByText('From one that had')).toBeVisible()
      await expect(chat(page).getByRole('button', { name: `Open session ${later.name}` })).toHaveCount(0)
      await chat(page).getByRole('button', { name: `Open session ${worker.name}` }).click()
      await expect(chat(page).getByText('the text of the worker')).toBeVisible()
    })

    test('a reload keeps the place, also far from the end', async ({ page }) => {
      for (let n = 0; n < 150; n++) {
        session.write('user', `ask ${n}.`)
        session.write('assistant', lines(`reply ${n}`, 3))
      }
      await openChat(page, project, session, device)
      await chat(page).getByRole('button', { name: /^Your prompts/ }).click()
      await chat(page).getByRole('group', { name: 'Your prompts' }).getByRole('button', { name: 'ask 20.' }).click()
      await scrollBy(page, 70)
      const text = 'reply 21 line 0'
      await expect(async () => expect(await topOf(page, text)).toBeGreaterThan(0)).toPass()
      const before = await topOf(page, text)
      await page.reload()
      await waitForAppReady(page)
      await expect(async () => expect(Math.abs(await topOf(page, text) - before)).toBeLessThanOrEqual(2)).toPass()
      await expect(arrow(page)).toBeVisible()
      await arrow(page).click()
      await expect(scroller(page).getByText('reply 149 line 2')).toBeInViewport()
      await page.reload()
      await waitForAppReady(page)
      await expect(scroller(page).getByText('reply 149 line 2')).toBeInViewport()
    })

    test('a reload keeps the place also at the line of a turn', async ({ page }) => {
      for (let n = 0; n < 60; n++) {
        session.write('user', `ask ${n}.`)
        session.write('edit', `/w/file-${n}.ts`, 'a', 'b')
        session.write('assistant', lines(`reply ${n}`, 6))
        session.write('turnEnd', 60_000)
      }
      await openChat(page, project, session, device)
      await chat(page).getByRole('button', { name: /^Your prompts/ }).click()
      await chat(page).getByRole('group', { name: 'Your prompts' }).getByRole('button', { name: 'ask 20.' }).click()
      // The upper half of the line is above the view.
      await scroller(page).evaluate(el => {
        const top = el.getBoundingClientRect().top
        const line = [...el.querySelectorAll('[data-turn-end]')].map(row => row.getBoundingClientRect()).find(box => box.top > top)!
        el.scrollTop += line.top + line.height / 2 - top
      })
      await page.waitForTimeout(400)
      const text = 'reply 20 line 0'
      const before = await topOf(page, text)
      expect(before).toBeGreaterThan(0)
      await page.reload()
      await waitForAppReady(page)
      await expect(async () => expect(Math.abs(await topOf(page, text) - before)).toBeLessThanOrEqual(2)).toPass()
      await expect(arrow(page)).toBeVisible()
    })

    test('Loading chat… is not there for a short wait', async ({ page }) => {
      session.write('assistant', 'the text')
      let open = () => {}
      const held = new Promise<void>((resolve) => { open = resolve })
      await page.route(/\/chat(\?|$)/, async (route) => { await held; await route.continue() })
      await openChat(page, project, session, device)
      const loading = chat(page).getByText('Loading chat…')
      const seen = await loading.evaluate(el => new Promise<number>((resolve) => {
        const { startTime } = el.getAnimations()[0]!
        const look = () => (getComputedStyle(el).visibility === 'visible' ? resolve(performance.now() - Number(startTime)) : requestAnimationFrame(look))
        look()
      }))
      expect(seen).toBeGreaterThanOrEqual(240)
      open()
      await expect(chat(page).getByText('the text')).toBeVisible()
      await expect(loading).toHaveCount(0)
    })

    test('a link in the text does not lie over the arrow', async ({ page }) => {
      session.write('assistant', Array.from({ length: 60 }, (_, n) => `[${`link ${n} `.repeat(20)}](https://example.com/${n})`).join('\n\n'))
      await openChat(page, project, session, device)
      for (const distance of [-600, -11, -11, -11]) {
        await scrollBy(page, distance)
        await expect(arrow(page)).toBeVisible()
        expect(await arrow(page).evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect()
          return [0.2, 0.5, 0.8].every(part => button.contains(document.elementFromPoint(left + width / 2, top + height * part)))
        })).toBe(true)
      }
    })

    test('the text of a session that ends stays until its pane closes', async ({ page }) => {
      session.write('assistant', 'the last words')
      await openChat(page, project, session, device)
      await expect(chat(page).getByText('the last words')).toBeVisible()
      // Each frame: with the signals of parallel tests, the pane closes less than a second later.
      const ended = page.waitForFunction(() => {
        const text = document.querySelector('[data-testid=chat-view]')?.textContent ?? ''
        return text.includes('Ended') && text.includes('the last words')
      }, null, { timeout: 10_000 })
      session.end()
      await ended
      await expect(chat(page)).toHaveCount(0, { timeout: 15_000 })
    })

    if (device === 'desktop') {
      test('what is typed after a click in the text goes to the message, from the first letter on', async ({ page, context }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        session.write('assistant', lines('reply', 60))
        await openChat(page, project, session, device)
        const text = scroller(page).getByText('reply line 58')
        await text.click()
        await page.keyboard.type('hello you')
        await expect(composer(page)).toHaveValue('hello you')

        await text.click({ clickCount: 3 })
        await page.keyboard.press('Control+c')
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('reply line 58')
        await text.click()
        await page.keyboard.press('Control+v')
        await expect(composer(page)).toHaveValue(/^hello youreply line 58\s*$/)

        await text.click()
        await page.keyboard.press('Shift+Space')
        await expect(arrow(page)).toBeVisible()
        await expect(composer(page)).toHaveValue(/^hello youreply line 58\s*$/)
        await expect(composer(page)).not.toBeFocused()
      })
    }
  })
}
