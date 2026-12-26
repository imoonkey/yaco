import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import {
  activityPanel, createFixtureProject, groupTab, runTag, selectProject, sectionHeader, seedSession, waitForAppReady, type FixtureProject,
  terminalText,
} from './helpers/workspace'

// The chat view of an agent session, end to end: the real server reads a provider
// log with the real parser, and `yaco agent send` types into a tmux pane where a
// fake agent logs what it gets. Every flow runs for both providers and both sizes.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
type Device = keyof typeof DEVICES

const chat = (page: Page) => page.getByTestId('chat-view')
const scroller = (page: Page) => page.getByTestId('chat-scroller')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const send = (page: Page) => chat(page).getByRole('button', { name: 'Send' })
const xterm = (page: Page) => page.locator('.yaco-terminal-xterm')
const pill = (page: Page) => chat(page).getByRole('button', { name: 'New messages' })
const toggle = (page: Page, to: 'chat' | 'terminal') => page.getByRole('button', { name: `Show ${to}`, exact: true })

/** Load the app and open `session` the way a user does: a tap on its row. */
async function openSession(page: Page, project: FixtureProject, session: string, device: Device): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  const list = device === 'phone' ? page : activityPanel(page)
  await expect(sectionHeader(page, 'Sessions')).toBeVisible()
  await list.getByText(session, { exact: true }).first().click()
}

async function openChat(page: Page, project: FixtureProject, session: string, device: Device): Promise<void> {
  await openSession(page, project, session, device)
  if (device === 'desktop') await toggle(page, 'chat').click()
  await expect(chat(page)).toBeVisible()
}

/** Scroll the transcript up as the device does it: swipes, which end in momentum, or
 *  a wheel. */
async function scrollUp(page: Page, distance: number): Promise<void> {
  const box = (await scroller(page).boundingBox())!
  const x = box.x + box.width / 2
  if (page.viewportSize()!.width > 700) {
    await page.mouse.move(x, box.y + box.height / 2)
    await page.mouse.wheel(0, -distance)
    return
  }
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y }] })
  for (let left = distance; left > 0; left -= 400) {
    const from = box.y + 200 // Below the notifications of other specs.
    await touch('touchStart', from)
    for (let moved = 40; moved <= Math.min(left, 400); moved += 40) await touch('touchMove', from + moved)
    await touch('touchEnd')
  }
}

/** Wait until momentum has ended. */
async function scrollEnd(page: Page): Promise<void> {
  // Read in the frame after the next, when what a scroll event caused is drawn.
  const position = () => scroller(page).evaluate(el => new Promise<number>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))
  }))
  let last = await position()
  await expect(async () => {
    const now = await position()
    const still = now === last
    last = now
    expect(still).toBe(true)
  }).toPass({ intervals: [150] })
}

const topOf = async (page: Page, text: string): Promise<number> =>
  (await scroller(page).getByText(text, { exact: true }).boundingBox())!.y

/** Counts what no scroll may do: a script that writes `scrollTop`. */
async function countScrollWrites(page: Page): Promise<() => Promise<number>> {
  await scroller(page).evaluate((el) => {
    const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(el, 'scrollTop', {
      get: () => native.get!.call(el) as number,
      set: (value: number) => {
        el.dataset.writes = String(Number(el.dataset.writes ?? 0) + 1)
        native.set!.call(el, value)
      },
    })
  })
  return () => scroller(page).evaluate(el => Number(el.dataset.writes ?? 0))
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
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('reads messages and tool calls, and receives an appended item', async ({ page }) => {
        session.write('user', 'Why does the build fail?')
        session.write('assistant', 'A **type error**. <img src=x onerror="window.pwned=1">')
        session.write('run', 'npm run build', 'error TS2322 in parser.ts', true)
        session.write('edit', '/repo/src/parser.ts', 'const a = ""', 'const a = 0')
        session.write('run', 'npm test', '12 passed')
        session.write('assistant', 'Fixed.')
        await openChat(page, project, session.name, device)

        await expect(scroller(page).getByText('Why does the build fail?')).toBeVisible()
        await expect(scroller(page).locator('strong', { hasText: 'type error' })).toBeVisible()
        await expect(scroller(page).getByText('<img src=x', { exact: false })).toBeVisible()
        expect(await page.evaluate(() => 'pwned' in window)).toBe(false)

        await expect(page.getByText('error TS2322 in parser.ts')).toHaveCount(0)
        await expect(page.getByText('npm run build')).toHaveCount(0)
        const group = page.getByRole('button', { name: /Made 1 edit, ran 2 commands/ })
        await expect(group).toContainText(/\w+\.ts\+\d+ −\d+/)
        await group.click()
        await page.getByRole('button', { name: /npm run build/ }).click()
        await expect(page.getByText('error TS2322 in parser.ts')).toBeInViewport()

        session.write('assistant', 'One more thing.')
        await expect(scroller(page).getByText('One more thing.')).toBeVisible()
      })

      test('shows the recap of Claude, apart from the messages', async ({ page }) => {
        test.skip(provider !== 'claude', 'Codex has no recap')
        session.write('user', 'Fix the build.')
        session.write('run', 'npm run build', 'ok')
        session.write('assistant', 'Fixed.')
        session.write('recap', 'The build works again. Next: the release notes.')
        await openChat(page, project, session.name, device)
        await expect(scroller(page).locator('[data-chat-kind="recap"]')).toHaveText('※ Recap The build works again. Next: the release notes.')
        await expect(page.getByRole('button', { name: 'Ran 1 command' })).toHaveText('Ran 1 commandnpm run build')
        if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/recap-${device}.png` })
      })

      test('opens a tool row in place', async ({ page }) => {
        for (let i = 0; i < 40; i++) session.write(i % 2 ? 'assistant' : 'user', `message ${i}`)
        const output = Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n')
        session.write('run', 'npm run build', output)
        session.write('run', 'npm test', output)
        session.write('assistant', 'Done.')
        await openChat(page, project, session.name, device)
        const group = scroller(page).getByRole('button', { name: /Ran 2 commands/ })
        // An open row hides its command, so the text finds it only while it is closed.
        const call = page.getByTestId('chat-tool-call').first().getByRole('button').first()
        await expect(scroller(page).getByText('Done.')).toBeInViewport()
        await scrollEnd(page)
        const groupTop = (await group.boundingBox())!.y
        const above = await topOf(page, 'message 39')

        for (const row of [group, call]) {
          await row.click({ position: { x: 20, y: 10 } }) // The arrow to the end can lie over the middle.
          await expect(row).toHaveAttribute('aria-expanded', 'true')
          await scrollEnd(page)
          expect(Math.abs((await group.boundingBox())!.y - groupTop)).toBeLessThanOrEqual(1)
          expect(Math.abs(await topOf(page, 'message 39') - above)).toBeLessThanOrEqual(1)
        }
        await expect(page.getByText('line 0', { exact: false }).first()).toBeAttached()

        await group.click()
        await expect(scroller(page).getByText('Done.')).toBeInViewport()
        await scrollEnd(page)
        expect(Math.abs((await group.boundingBox())!.y - groupTop)).toBeLessThanOrEqual(1)
      })

      test('loads older messages without a jump', async ({ page }) => {
        for (let i = 0; i < 150; i++) session.write(i % 2 ? 'assistant' : 'user', `message ${i}`)
        let release = () => {}
        const held = new Promise<void>((resolve) => { release = resolve })
        await page.route('**/chat?before=*', async (route) => { await held; await route.continue() })
        await openChat(page, project, session.name, device)
        await expect(scroller(page).getByText('message 149', { exact: true })).toBeInViewport()
        await expect(scroller(page).getByText('message 80', { exact: true })).toHaveCount(0)

        await scrollUp(page, 8000)
        await expect(scroller(page).getByText('message 90', { exact: true })).toBeInViewport()
        await scrollEnd(page)
        const before = await topOf(page, 'message 92')
        release()
        await expect(scroller(page).getByText('message 80', { exact: true })).toBeAttached()
        await scrollEnd(page)
        expect(Math.abs(await topOf(page, 'message 92') - before)).toBeLessThanOrEqual(1)

        await expect(async () => {
          await scrollUp(page, 8000)
          await expect(scroller(page).getByText('message 0', { exact: true })).toBeInViewport({ timeout: 500 })
        }).toPass()
        await expect(page.getByText('Loading earlier messages…')).toHaveCount(0)
      })

      test('holds still while the user reads, and the pill jumps to the new messages', async ({ page }) => {
        for (let i = 0; i < 40; i++) session.write(i % 2 ? 'assistant' : 'user', `message ${i}`)
        await openChat(page, project, session.name, device)
        await expect(scroller(page).getByText('message 39', { exact: true })).toBeInViewport()
        const writes = await countScrollWrites(page)
        await scrollUp(page, 400)
        await expect(scroller(page).getByText('message 39', { exact: true })).not.toBeInViewport()
        await scrollEnd(page)
        const before = await topOf(page, 'message 28')

        session.write('user', 'a late question')
        session.write('assistant', 'a late answer')
        await expect(pill(page)).toBeVisible()
        await scrollEnd(page)
        expect(await topOf(page, 'message 28')).toBe(before)
        expect(await writes()).toBe(0)

        await pill(page).click()
        await expect(scroller(page).getByText('a late answer')).toBeInViewport()
        await expect(pill(page)).toHaveCount(0)
        expect(await writes()).toBe(1) // The counter works, and the list is the same one.
        session.write('assistant', 'and one more')
        await expect(scroller(page).getByText('and one more')).toBeInViewport()
      })

      test('Cmd+J switches the view and moves the focus with it', async ({ page }) => {
        test.skip(device !== 'desktop', 'a phone has no Cmd key')
        await openChat(page, project, session.name, device)
        await composer(page).fill('a draft')
        await page.keyboard.press('Meta+j')
        await expect(chat(page)).toHaveCount(0)
        await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
        await page.keyboard.press('Meta+j')
        await expect(composer(page)).toBeFocused()
        await expect(composer(page)).toHaveValue('a draft')
      })

      test('keeps the draft over a reload, until it is sent', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await composer(page).fill('a long draft')
        await page.reload()
        await expect(composer(page)).toHaveValue('a long draft')
        await send(page).click()
        await expect(composer(page)).toHaveValue('')
        await expect(scroller(page).locator('[data-chat-kind="user"]')).toHaveText('a long draft', { timeout: 15_000 })
        await page.reload()
        await expect(composer(page)).toHaveValue('')
      })

      test('a notice leaves the buttons of the header and all of the chat free', async ({ page }) => {
        test.skip(device !== 'phone', 'phone only')
        session.write('user', 'Fix the build.')
        session.write('assistant', 'Fixed.')
        await openChat(page, project, session.name, device)
        const crashed = `crash-${session.name}`
        seedSession({ handle: crashed, sessionPath: project.path, status: 'crashed', exitCode: 3, statusEnteredAt: new Date().toISOString(), spawnedBy: 'user:web' })
        const notice = page.getByTestId('mobile-notice').filter({ hasText: 'Crashed (exit 3)' })
        await expect(notice).toBeVisible({ timeout: 15_000 })
        const box = (await notice.boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual((await chat(page).boundingBox())!.y)
        expect(box.x + box.width).toBeLessThan((await page.getByRole('button', { name: 'Show terminal' }).boundingBox())!.x)
      })

      test('sits right above the keyboard when iOS also pans the page', async ({ page }) => {
        test.skip(device !== 'phone', 'phone only')
        // Headless Chromium has no keyboard: this viewport reports what iOS does.
        await page.addInitScript(() => {
          const ios = Object.assign(new EventTarget(), { height: window.innerHeight, pageTop: 0 })
          Object.defineProperty(window, 'visualViewport', { value: ios })
          delete (Navigator.prototype as { virtualKeyboard?: unknown }).virtualKeyboard
        })
        await openChat(page, project, session.name, device)
        await composer(page).tap()
        await expect(composer(page)).toBeFocused()
        await page.keyboard.type('typed after a tap')
        await expect(composer(page)).toHaveValue('typed after a tap')
        const visible = await page.evaluate(() => {
          const ios = window.visualViewport as unknown as EventTarget & { height: number; pageTop: number }
          ios.pageTop = 336
          ios.height = window.innerHeight - 336
          ios.dispatchEvent(new Event('resize'))
          return { top: ios.pageTop, bottom: ios.pageTop + ios.height }
        })
        const box = (await chat(page).boundingBox())!
        expect(box.y).toBeGreaterThanOrEqual(visible.top)
        expect(Math.round(box.y + box.height)).toBe(visible.bottom)
      })

      test('sends a message to the agent, then stops it', async ({ page }) => {
        await openChat(page, project, session.name, device)
        await expect(page.getByText('No messages yet')).toBeVisible()
        await composer(page).click()
        await page.keyboard.type('- first line')
        await page.keyboard.press(device === 'phone' ? 'Enter' : 'Shift+Enter')
        await page.keyboard.type('second line')
        await expect(composer(page)).toHaveValue('- first line\nsecond line')
        if (device === 'phone') await send(page).click()
        else await page.keyboard.press('Enter')

        await expect(composer(page)).toHaveValue('')
        const bubble = scroller(page).locator('[data-chat-kind="user"]')
        await expect(bubble).toHaveText('- first line\nsecond line', { timeout: 15_000 })
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)

        await expect(chat(page).getByTestId('chat-working')).toHaveText(/^Working/)
        await chat(page).getByRole('button', { name: 'Stop' }).click()
        await expect(scroller(page).getByText('Interrupted')).toBeVisible()
        await expect(chat(page).getByRole('button', { name: 'Stop' })).toHaveCount(0)
      })

      test('a message that waits is Queued, also after a reload, until the log has it', async ({ page }) => {
        session.write('user', 'Build it')
        session.setStatus('processing')
        await openChat(page, project, session.name, device)
        await expect(chat(page).getByTestId('chat-working')).toHaveText(/^Working/)
        await composer(page).fill('wait: then run it')
        await send(page).click()
        const waiting = page.getByTestId('chat-sent')
        // On one line, as its record will be: a change of the wrap moves the end of the chat.
        const bubble = waiting.locator('.chat-bubble')
        await expect(bubble).toBeVisible()
        const lines = await bubble.evaluate(el => (el.clientHeight - 14) / parseFloat(getComputedStyle(el).lineHeight))
        expect(Math.round(lines)).toBe(1)
        await expect(waiting).toHaveText(/^wait: then run itQueued/)
        await page.reload()
        await expect(waiting).toHaveText(/^wait: then run itQueued/)
        await expect(page.getByText('Not confirmed', { exact: false })).toHaveCount(0)

        await chat(page).getByRole('button', { name: 'Stop' }).click()
        await expect(scroller(page).locator('[data-chat-kind="user"]').last()).toHaveText('wait: then run it')
        await expect(waiting).toHaveCount(0)
      })

      test('a send does not join text that is typed in the terminal', async ({ page }) => {
        await openChat(page, project, session.name, device)
        session.press('-l', 'half a thought')
        await composer(page).fill('run it')
        await send(page).click()
        await expect(chat(page).getByRole('alert')).toContainText('input box of the terminal holds unsent text')
        await expect(composer(page)).toHaveValue('run it')
        await expect(page.getByTestId('chat-sent')).toHaveCount(0)

        session.press('C-u')
        await send(page).click()
        await expect(scroller(page).locator('[data-chat-kind="user"]')).toHaveText(['run it'], { timeout: 15_000 })
      })

      test('neither a send nor a Stop reaches a dialog that the status does not show', async ({ page }) => {
        session.write('user', 'Ask twice')
        session.setStatus('processing')
        await openChat(page, project, session.name, device)
        await expect(chat(page).getByTestId('chat-working')).toHaveText(/^Working/)
        session.press('C-g')
        await composer(page).fill('go on')
        await send(page).click()
        const alert = chat(page).getByRole('alert')
        await expect(alert).toContainText('Your message was not sent.')
        await expect(chat(page).getByRole('button', { name: 'Close it' })).toHaveCount(0) // Escape would answer a dialog.
        await expect(composer(page)).toHaveValue('go on')
        await composer(page).fill('')
        await chat(page).getByRole('button', { name: 'Stop' }).click()
        await expect(alert).toContainText('The agent was not stopped.')
        await expect(scroller(page).locator('[data-chat-kind="user"]')).toHaveText(['Ask twice'])

        session.press('Enter') // The user answers it in the terminal.
        await expect(scroller(page).locator('[data-chat-kind="user"]').last()).toHaveText('APPROVED')
        await composer(page).fill('go on')
        await send(page).click()
        await expect(scroller(page).locator('[data-chat-kind="user"]').last()).toHaveText('go on', { timeout: 15_000 })
      })

      test('offers the reply that Claude suggests, and only fills the draft with it', async ({ page }) => {
        session.write('assistant', 'Fixed.')
        await openChat(page, project, session.name, device)
        const suggestion = page.getByTestId('chat-suggestion')
        if (provider === 'codex') {
          const asked = await page.waitForResponse('**/suggestion')
          expect(await asked.json()).toEqual({ text: null })
          await expect(suggestion).toHaveCount(0)
          return
        }
        await expect(suggestion).toContainText('Run the tests.')
        if (device === 'phone') await suggestion.tap()
        else {
          await composer(page).click()
          await page.keyboard.press('Tab')
        }
        await expect(composer(page)).toHaveValue('Run the tests.')
        await expect(suggestion).toHaveCount(0)
        await expect(scroller(page).locator('[data-chat-kind="user"]')).toHaveCount(0)
      })

      test('a blocked session sends no text; its card opens the terminal', async ({ page }) => {
        session.write('user', 'Clean the build folder')
        await openChat(page, project, session.name, device)
        await composer(page).fill('go on')
        session.setStatus('blocked', { blockReason: 'permission', notice: 'Bash: rm -rf build' })
        await expect(page.getByText('Needs approval').last()).toBeVisible()
        await expect(chat(page).getByText('Bash: rm -rf build')).toBeVisible()
        await composer(page).fill('go on, then test')
        await expect(send(page)).toBeDisabled()

        await chat(page).getByRole('button', { name: 'Open Terminal' }).click()
        await expect(xterm(page)).toBeVisible()
        await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
        await expect(chat(page)).toHaveCount(0)

        session.setStatus('idle')
        await toggle(page, 'chat').click()
        await expect(composer(page)).toHaveValue('go on, then test')
        await expect(send(page)).toBeEnabled()
      })

      test('the toggle switches the view and a reload keeps it', async ({ page }) => {
        session.write('assistant', 'Hello from the log')
        await openSession(page, project, session.name, device)
        const first = device === 'phone' ? chat(page) : xterm(page)
        const second = device === 'phone' ? xterm(page) : chat(page)
        const gone = (view: typeof first) => expect(view.filter({ visible: true })).toHaveCount(0)
        await expect(first).toBeVisible()
        await toggle(page, device === 'phone' ? 'terminal' : 'chat').click()
        await expect(second).toBeVisible()
        await gone(first)
        await page.reload()
        await expect(second).toBeVisible()
        await expect(first).toHaveCount(0)
      })

      test('a session that ends does not stay on the screen', async ({ page }) => {
        session.write('assistant', 'Bye')
        await openChat(page, project, session.name, device)
        await expect(scroller(page).getByText('Bye')).toBeVisible()
        session.end()
        await expect(page.getByText(device === 'phone' ? 'Select a session to attach terminal' : 'No files open')).toBeVisible({ timeout: 10_000 })
      })
    })
  }

  test.describe(`${device}, shell`, () => {
    test.use(DEVICES[device])
    test('a shell session is a terminal and has no toggle', async ({ page, request }) => {
      const project = await createFixtureProject(request)
      const name = `shell-${runTag()}`
      try {
        const started = await request.post('/api/sessions/start', { data: { provider: 'shell', cwd: project.path, name } })
        expect(started.ok()).toBe(true)
        await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
        await openSession(page, project, name, device)
        await expect(xterm(page)).toBeVisible()
        if (device === 'desktop') await expect(groupTab(page, name)).toBeVisible()
        await expect(page.getByRole('button', { name: /^Show (chat|terminal)$/ })).toHaveCount(0)
        await page.keyboard.press('Meta+j')
        expect(await page.evaluate(() => localStorage.getItem('yaco-agent-view'))).toBe('chat')
      } finally {
        await request.post(`/api/sessions/${name}/close`)
        await project.dispose()
      }
    })
  })
}
