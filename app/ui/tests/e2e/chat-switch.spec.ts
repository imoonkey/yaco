import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, selectProject, waitForAppReady, type FixtureProject, terminalText } from './helpers/workspace'

// A switch between Chat and Terminal, from the second one on: nothing loads and
// nothing attaches again on a desktop, and a phone in Chat holds no tmux client.

const chat = (page: Page) => page.getByTestId('chat-view')
const composer = (page: Page) => chat(page).getByRole('textbox', { name: 'Message' })
const xterm = (page: Page) => page.locator('.yaco-terminal-xterm').filter({ visible: true })
const toggle = (page: Page, to: 'chat' | 'terminal') => page.getByRole('button', { name: `Show ${to}`, exact: true })
const row = (page: Page, session: string, phone: boolean) => (phone ? page : activityPanel(page)).getByText(session, { exact: true }).first()

/** Counts how often a text comes on screen, also for one frame. */
async function countText(page: Page, text: string): Promise<() => Promise<number>> {
  await page.evaluate((wanted) => {
    const counter = window as unknown as { seen: number }
    counter.seen = 0
    new MutationObserver((changes) => {
      for (const node of changes.flatMap(change => [...change.addedNodes])) if (node.textContent?.includes(wanted)) counter.seen++
    }).observe(document.body, { childList: true, subtree: true })
  }, text)
  return () => page.evaluate(() => (window as unknown as { seen: number }).seen)
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const provider of ['claude', 'codex'] as Provider[]) {
  test.describe(provider, () => {
    let project: FixtureProject
    let session: FakeSession
    const extra: FakeSession[] = []

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request)
      session = new FakeSession(project, provider)
      session.write('assistant', 'Hello from the log')
    })
    test.afterEach(async () => {
      try { for (const s of [session, ...extra.splice(0)]) s.dispose() } finally { await project.dispose() }
    })

    test.describe('desktop', () => {
      test.use({ viewport: { width: 1280, height: 800 } })

      test('a session that is renamed elsewhere keeps its tab, and a new one with the old name does not take it', async ({ page }) => {
        const tabs = page.locator('[data-testid="group-tab"][data-tab-kind="terminal"]')
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await row(page, session.name, false).click()
        await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
        const before = session.name
        session.rename(`${before}-new`)
        await expect(tabs).toHaveAttribute('title', `${before}-new`)
        const other = new FakeSession(project, provider)
        extra.push(other)
        other.rename(before)
        await expect(row(page, before, false)).toBeVisible()
        await expect(tabs).toHaveCount(1)
        await expect(tabs).toHaveAttribute('title', `${before}-new`)
        await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
      })

      test('a session that is renamed elsewhere keeps its chat draft and its pin, also over a reload, and a new one with the old name gets none', async ({ page, request }) => {
        const pins = async () => (await request.get(`/api/ui-state/pinned-sessions?project=${encodeURIComponent(project.name)}`)).json()
        const tabs = page.locator('[data-testid="group-tab"][data-tab-kind="terminal"]')
        const open = async () => {
          await page.goto('/')
          await waitForAppReady(page)
          await selectProject(page, project.name)
        }
        await open()
        const before = session.name
        await row(page, before, false).click()
        await toggle(page, 'chat').click()
        await composer(page).fill('not sent yet')
        await request.put(`/api/ui-state/pinned-sessions?project=${encodeURIComponent(project.name)}`, { data: { sessions: [before] } })

        session.rename(`${before}-new`)
        await expect(tabs).toHaveAttribute('title', `${before}-new`)
        await expect.poll(pins).toEqual([`${before}-new`])
        await expect(composer(page)).toHaveValue('not sent yet')
        const other = new FakeSession(project, provider)
        extra.push(other)
        other.rename(before)
        await row(page, before, false).click()
        await expect(tabs).toHaveAttribute('title', before)
        await expect(composer(page)).toHaveValue('')
        expect(await pins()).toEqual([`${before}-new`])

        await page.goto('about:blank')
        session.rename(`${before}-newer`)
        await expect.poll(pins).toEqual([`${before}-newer`])
        await open()
        await row(page, `${before}-newer`, false).click()
        await expect(composer(page)).toHaveValue('not sent yet')
      })

      test('from the second switch on nothing loads and nothing attaches, and the focus follows', async ({ page }) => {
        const sockets: string[] = []
        page.on('websocket', ws => { if (ws.url().includes('/ws/terminal/')) sockets.push(ws.url()) })
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await row(page, session.name, false).click()
        await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
        await toggle(page, 'chat').click()
        await expect(chat(page).getByText('Hello from the log')).toBeVisible()
        await expect(composer(page)).toBeFocused()
        const loading = await countText(page, 'Loading chat…')

        for (const [i, press] of ['toggle', 'Cmd+J', 'toggle'].entries()) {
          const go = (to: 'chat' | 'terminal') => (press === 'toggle' ? toggle(page, to).click() : page.keyboard.press('Meta+j'))
          await go('terminal')
          await expect(chat(page)).toHaveCount(0)
          await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
          await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
          await page.keyboard.type(`t${i}`)
          await expect.poll(() => terminalText(xterm(page))).toContain(`t${i}`)
          await go('chat')
          await expect(chat(page).getByText('Hello from the log')).toBeVisible()
          await expect(composer(page)).toBeFocused()
          await page.keyboard.type(`c${i}`)
        }
        await expect(composer(page)).toHaveValue('c0c1c2')
        expect(await loading()).toBe(0)
        expect(sockets).toHaveLength(1)
        expect(session.clients()).toBe(1)
        // What was typed in Chat did not reach the terminal behind it.
        await toggle(page, 'terminal').click()
        await expect.poll(() => terminalText(xterm(page))).toContain('t0t1t2')
        await expect.poll(() => terminalText(xterm(page))).not.toContain('c0')
      })

      test('a terminal behind the chat does not resize the tmux window', async ({ page }) => {
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await row(page, session.name, false).click()
        await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
        const size = session.windowSize()
        await toggle(page, 'chat').click()
        await expect(chat(page)).toBeVisible()
        await page.setViewportSize({ width: 1000, height: 600 })
        await page.waitForTimeout(1000)
        expect(session.windowSize()).toBe(size)
        await toggle(page, 'terminal').click()
        await expect.poll(() => session.windowSize()).not.toBe(size)
      })

      test('a pane that starts in Chat attaches no terminal', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await row(page, session.name, false).click()
        await expect(chat(page).getByText('Hello from the log')).toBeVisible()
        await expect(page.locator('.yaco-terminal-xterm')).toHaveCount(0)
        expect(session.clients()).toBe(0)
      })

      test('with two panes, Cmd+J leaves the focus in the pane that has it', async ({ page }) => {
        const other = new FakeSession(project, provider)
        extra.push(other)
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await row(page, session.name, false).dblclick()
        await expect(xterm(page)).toHaveCount(1)
        await page.locator('[data-testid="split-group-right"]').first().click()
        await page.locator('[data-group-id="group:1"]').getByTestId('group-empty-area').click() // The terminal moved to the new group.
        await row(page, other.name, false).dblclick()
        await expect(xterm(page)).toHaveCount(2)
        for (const i of [0, 1]) {
          await xterm(page).nth(i).click()
          const pane = page.locator('[data-panel-leaf="terminal"]').nth(i)
          await expect(pane.locator('.xterm-helper-textarea')).toBeFocused()
          await page.keyboard.press('Meta+j')
          await expect(pane.getByRole('textbox', { name: 'Message' })).toBeFocused()
          await page.keyboard.press('Meta+j')
          await expect(pane.locator('.xterm-helper-textarea')).toBeFocused()
        }
      })
    })

    for (const phone of [true, false]) {
      test.describe(phone ? 'phone' : 'desktop', () => {
        test.use(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } })

        test('a /clear in Terminal gives the new log, and the chat shows no loading', async ({ page }) => {
          await page.addInitScript(() => { if (!localStorage.getItem('yaco-agent-view')) localStorage.setItem('yaco-agent-view', 'chat') })
          await page.goto('/')
          await waitForAppReady(page)
          await selectProject(page, project.name)
          await row(page, session.name, phone).click()
          await expect(chat(page).getByText('Hello from the log')).toBeVisible()
          await toggle(page, 'terminal').click()
          await expect.poll(() => terminalText(xterm(page))).toContain('FAKE AGENT READY')
          await expect.poll(() => session.clients()).toBe(1)
          session.clear()
          session.write('assistant', 'A fresh start')
          const loading = await countText(page, 'Loading chat…')
          await toggle(page, 'chat').click()
          await expect(chat(page).getByText('A fresh start')).toBeVisible()
          await expect(chat(page).getByText('Hello from the log')).toHaveCount(0)
          expect(await loading()).toBe(0)
          await expect.poll(() => session.clients()).toBe(phone ? 0 : 1)
          await expect(page.locator('.yaco-terminal-xterm')).toHaveCount(phone ? 0 : 1)
        })

        test('a chat that is left right after a send comes back with the newest part, the message and the draft', async ({ page }) => {
          const other = new FakeSession(project, provider)
          extra.push(other)
          other.write('assistant', 'The other log')
          session.setStatus('processing')
          await page.addInitScript(() => localStorage.setItem('yaco-agent-view', 'chat'))
          await page.goto('/')
          await waitForAppReady(page)
          await selectProject(page, project.name)
          const go = async (to: FakeSession) => {
            if (phone && await chat(page).isVisible()) await page.goBack()
            await row(page, to.name, phone).click()
          }
          await go(session)
          await expect(chat(page).getByText('Hello from the log')).toBeVisible()
          for (let i = 0; i < 150; i++) session.write('assistant', `Line ${i}.`)
          await expect(chat(page).getByText('Line 149.')).toBeVisible()
          const drawn = chat(page).locator('.chat-block')
          expect(await drawn.count()).toBeGreaterThan(140)

          await composer(page).fill('wait: then run it')
          await chat(page).getByRole('button', { name: 'Send' }).click()
          const waiting = page.getByTestId('chat-sent')
          await expect(waiting).toHaveText(/^wait: then run itQueued/)
          await composer(page).fill('my next words')
          await go(other)
          await expect(chat(page).getByText('The other log')).toBeVisible()
          await go(session)
          await expect(waiting).toHaveText(/^wait: then run itQueued/)
          await expect(composer(page)).toHaveValue('my next words')
          await expect(chat(page).getByText('Line 149.')).toBeVisible()
          // A desktop keeps the tab of the chat behind the other one.
          if (phone) expect(await drawn.count()).toBeLessThan(70)

          await chat(page).getByRole('button', { name: 'Stop' }).click()
          await expect(waiting).toHaveCount(0)
          await expect(chat(page).locator('[data-chat-kind="user"]')).toHaveText('wait: then run it')
          await expect(async () => {
            await page.getByTestId('chat-scroller').filter({ visible: true }).evaluate((el) => { el.scrollTop = -el.scrollHeight })
            await expect(chat(page).getByText('Hello from the log')).toBeVisible({ timeout: 500 })
          }).toPass()
        })
      })
    }
  })
}
