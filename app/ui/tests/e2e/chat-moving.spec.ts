import { existsSync } from 'node:fs'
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
/** A key scrolls smoothly. */
const scrollRest = (page: Page) => scroller(page).evaluate(async (el) => {
  for (let last = NaN, still = 0; still < 5; last = el.scrollTop) {
    await new Promise(requestAnimationFrame)
    still = el.scrollTop === last ? still + 1 : 0
  }
})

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

    test('the pill leads to a line above the first new row, and the line goes with the next message', async ({ page }) => {
      session.write('assistant', lines('reply', 60))
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('reply line 59')).toBeInViewport()
      const line = scroller(page).getByRole('separator', { name: 'New' })
      await scrollBy(page, -600)
      session.write('assistant', lines('news', 60))
      await expect(news(page)).toBeVisible()
      await expect(line).toHaveCount(0)
      await news(page).click()
      const lineTop = () => line.evaluate(el => Math.round(el.getBoundingClientRect().top - el.closest('.chat-scroller')!.getBoundingClientRect().top))
      await expect.poll(lineTop).toBe(8)
      await expect(scroller(page).getByText('news line 0')).toBeInViewport()
      await arrow(page).click()
      await expect(scroller(page).getByText('news line 59')).toBeInViewport()
      await expect(line).toHaveCount(1)
      await composer(page).fill('go on')
      await chat(page).getByRole('button', { name: 'Send', exact: true }).click()
      await expect(line).toHaveCount(0)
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

    test('a long live answer stops at its start on a phone, reads on without a jump, and the arrow follows again', async ({ page }) => {
      for (let n = 0; n < 210; n++) session.write(n % 2 ? 'assistant' : 'user', `row ${n}`) // More than are drawn.
      session.write('user', 'ask')
      session.write('assistant', lines('before', 40))
      session.setStatus('processing')
      session.hook('UserPromptSubmit', 'A')
      await openChat(page, project, session, device)
      await expect(scroller(page).getByText('before line 39')).toBeInViewport()
      await expect.poll(() => existsSync(session.liveText)).toBe(true)
      const reply = session.reply('A')
      const part = (from: number) => `${Array.from({ length: 10 }, (_, n) => `text line ${from + n}`).join('\n\n')}\n\n`
      for (let from = 0; from < 60; from += 10) {
        reply.piece(part(from))
        await page.waitForTimeout(150)
      }
      if (device === 'desktop') {
        await expect(scroller(page).getByText('text line 59')).toBeInViewport()
        await expect(arrow(page)).toHaveCount(0)
        return
      }
      await expect.poll(() => topOf(page, 'text line 0')).toBeCloseTo(8, 0)
      await expect(arrow(page)).toBeVisible()
      reply.piece('text line 60', true)
      reply.log()
      await page.waitForTimeout(500)
      expect(await topOf(page, 'text line 0')).toBeCloseTo(8, 0)
      for (let n = 0; n < 220; n++) session.write(n % 2 ? 'assistant' : 'user', `later ${n}`)
      await page.waitForTimeout(500)

      const seen = () => scroller(page).evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect()
        const rows = [...el.querySelectorAll('.chat-block p')].filter(p => /^text line/.test(p.textContent!) && p.getBoundingClientRect().top < bottom && p.getBoundingClientRect().bottom > top)
        return rows.map(p => Number(p.textContent!.split(' ')[2]))
      })
      let last = await seen()
      for (let i = 0; i < 30 && !last.includes(60); i++) {
        await scrollBy(page, 300)
        await page.waitForTimeout(250)
        const now = await seen()
        expect(now[0]!).toBeLessThanOrEqual(last.at(-1)! + 1) // No line is jumped over.
        last = now
      }
      expect(last).toContain(60)
      await arrow(page).click()
      await expect(scroller(page).getByText('later 219')).toBeInViewport()
      await expect(arrow(page)).toHaveCount(0)
      session.write('assistant', 'and then')
      await expect(scroller(page).getByText('and then')).toBeInViewport()
    })

    if (device === 'phone') {
      test('a tap on the name of the session opens the list of sessions over the chat', async ({ page }) => {
        const other = new FakeSession(project, 'claude', 'other')
        extra.push(other)
        session.write('assistant', 'here')
        other.write('assistant', 'there')
        await openChat(page, project, session, device)
        const name = (s: FakeSession) => page.getByRole('button', { name: s.name, exact: true })
        const list = page.getByTestId('sessions-over-chat')
        await name(session).click()
        await expect(list).toBeVisible()
        await page.goBack()
        await expect(list).toHaveCount(0)
        await expect(chat(page).getByText('here', { exact: true })).toBeVisible()
        await name(session).click()
        await list.getByText(session.name, { exact: true }).click()
        await expect(list).toHaveCount(0)
        await name(session).click()
        await list.getByText(other.name, { exact: true }).click()
        await expect(list).toHaveCount(0)
        await expect(chat(page).getByText('there', { exact: true })).toBeVisible()
        await expect(name(other)).toBeVisible()
      })
    }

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
      })

      test('after a click in the text an input method composes from the first letter on', async ({ page }) => {
        session.write('assistant', lines('reply', 60))
        await openChat(page, project, session, device)
        const top = await topOf(page, 'reply line 58')
        await scroller(page).getByText('reply line 58').click()
        expect(await topOf(page, 'reply line 58')).toBe(top)
        const cdp = await page.context().newCDPSession(page)
        for (const text of ['n', 'ni', 'nihao']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
        await cdp.send('Input.insertText', { text: '你好' })
        await expect(composer(page)).toHaveValue('你好')
      })

      test('Cmd+F finds in the whole chat, also what is not drawn, and a second one is that of the browser', async ({ page }) => {
        session.write('user', `the needle of the start\n${Array.from({ length: 12 }, (_, n) => `more ${n}`).join('\n')}`)
        for (let n = 0; n < 260; n++) session.write(n % 2 ? 'assistant' : 'user', n === 131 ? 'a **nee**dle in the middle' : `message ${n}`)
        session.write('assistant', 'the needle of the end')
        await openChat(page, project, session, device)
        await expect(scroller(page).getByText('the needle of the end')).toBeInViewport()
        await scroller(page).getByText('the needle of the end').click()
        await page.keyboard.press('ControlOrMeta+f')
        const bar = chat(page).getByRole('search')
        const input = bar.getByRole('textbox')
        await expect(input).toBeFocused()
        const top = await topOf(page, 'the needle of the end')
        await page.keyboard.type('NEEDLE')
        await expect(bar.getByRole('status')).toHaveText('3')
        await page.keyboard.press('Enter')
        await expect(bar.getByRole('status')).toHaveText('3 of 3')
        expect(await topOf(page, 'the needle of the end')).toBe(top) // It is in view: nothing moves.
        await page.keyboard.press('Enter')
        await expect(scroller(page).getByText('dle in the middle')).toBeInViewport()
        await page.keyboard.press('Enter')
        await expect(bar.getByRole('status')).toHaveText('1 of 3')
        await expect(scroller(page).getByText('the needle of the start')).toBeInViewport()
        await expect(scroller(page).getByText('more 11')).toBeInViewport() // The long prompt is open.
        const [under, match] = await Promise.all([bar, scroller(page).getByText('the needle of the start')].map(part => part.boundingBox()))
        expect(match!.y).toBeGreaterThanOrEqual(under!.y + under!.height)
        expect(await page.evaluate(() => CSS.highlights.get('chat-find-now')!.size)).toBe(1)
        await page.keyboard.press('Backspace')
        await expect(input).toHaveValue('NEEDL')
        const prevented = page.evaluate(() => new Promise(done => window.addEventListener('keydown', e => { if (e.key === 'f') done(e.defaultPrevented) })))
        await page.keyboard.press('ControlOrMeta+f')
        expect(await prevented).toBe(false)
        await expect(bar).toHaveCount(0)
        await arrow(page).click()
        await page.keyboard.press('ControlOrMeta+f')
        await page.keyboard.press('Escape')
        await expect(bar).toHaveCount(0)
        await expect(composer(page)).toBeFocused()
      })

      test('until the user types, the keys after a click are those of a reader', async ({ page }) => {
        session.write('assistant', lines('reply', 200))
        session.setStatus('processing')
        await openChat(page, project, session, device)
        await expect(page.getByRole('button', { name: 'Stop' })).toBeEnabled()
        await composer(page).fill('a draft')
        let requests = 0
        page.on('request', (r) => { if (r.method() === 'POST' && /\/(send|interrupt)$/.test(r.url())) requests++ })
        const at = () => scroller(page).evaluate(el => Math.round(el.scrollTop))
        const text = scroller(page).getByText('reply line 198')
        const higher = async (key: string) => {
          const before = await at()
          await page.keyboard.press(key)
          await expect.poll(at).toBeLessThan(before)
          await scrollRest(page)
          await expect(composer(page)).toBeFocused()
        }
        await text.click()
        for (const key of ['PageUp', 'Shift+Space', 'ArrowUp', 'ArrowUp', 'Home']) await higher(key)
        await page.keyboard.press('Space')
        await expect.poll(at).toBeGreaterThan(await scroller(page).evaluate(el => el.clientHeight - el.scrollHeight))
        for (const key of ['Enter', 'Escape', 'Backspace']) await page.keyboard.press(key)
        await expect(composer(page)).toHaveValue('a draft')
        expect(requests).toBe(0)
        await page.keyboard.type('!')
        await expect(composer(page)).toHaveValue('a draft!')
      })

      test('a selection can still grow with Shift from the place of a click, and a double click selects', async ({ page }) => {
        session.write('assistant', lines('reply', 60))
        await openChat(page, project, session, device)
        const selected = () => page.evaluate(() => getSelection()!.toString())
        const line = (n: number) => scroller(page).getByText(`reply line ${n}`)
        await line(56).click({ position: { x: 2, y: 5 } })
        await expect(composer(page)).toBeFocused()
        await line(58).click({ position: { x: 2, y: 5 }, modifiers: ['Shift'] })
        await expect.poll(selected).toContain('reply line 57')
        await expect(composer(page)).not.toBeFocused()
        await line(56).click({ position: { x: 2, y: 5 } })
        await line(56).dblclick({ position: { x: 8, y: 5 } })
        await expect.poll(selected).toMatch(/^reply\s*$/)
        await expect(composer(page)).not.toBeFocused()
      })
    }
  })
}
