import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { DEVICES, FakeSession } from './helpers/chat'
import { activityPanel, allGroups, createFixtureProject, groupBody, groupTab, selectProject, terminalText, waitForAppReady, type FixtureProject } from './helpers/workspace'

// One user with several agents side by side.

test.use({ ...DEVICES.desktop, viewport: { width: 1920, height: 1080 } })

const NAMES = ['agent-one', 'agent-two', 'agent-three', 'agent-four']
let project: FixtureProject
let agents: FakeSession[] = []

test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request)
  agents = NAMES.map(name => new FakeSession(project, 'claude', `${name}-${Math.random().toString(36).slice(2, 6)}`))
})
test.afterEach(async () => {
  for (const agent of agents) agent.dispose()
  await project.dispose()
})

const row = (page: Page, agent: FakeSession) => activityPanel(page).getByText(agent.name, { exact: true }).first()

async function open(page: Page, view: 'chat' | 'terminal'): Promise<void> {
  await page.addInitScript(value => localStorage.setItem('yaco-agent-view', value), view)
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await row(page, agents[0]).click()
  await expect(groupTab(page, agents[0].name)).toBeVisible()
}

async function openBeside(page: Page, agent: FakeSession): Promise<void> {
  await row(page, agent).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open beside' }).click()
  await expect(page.getByRole('menuitem')).toHaveCount(0) // It fades out.
  await expect(groupTab(page, agent.name)).toBeVisible()
}

const widths = (page: Page) => allGroups(page).evaluateAll(groups => groups.map(group => group.clientWidth))
const spread = async (page: Page) => { const all = await widths(page); return Math.max(...all) - Math.min(...all) }

test('four agents side by side get equal widths, also after one of them closes', async ({ page }) => {
  await open(page, 'terminal')
  for (const agent of agents.slice(1)) await openBeside(page, agent)
  await expect(allGroups(page)).toHaveCount(4)
  await expect.poll(() => spread(page)).toBeLessThanOrEqual(3)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => Math.max(...await widths(page))).toBeLessThan(300)
  expect(await spread(page)).toBeLessThanOrEqual(3)

  await page.keyboard.press('Meta+w')
  await expect(allGroups(page)).toHaveCount(3)
  await expect.poll(() => spread(page)).toBeLessThanOrEqual(3)
})

test('a terminal that gets narrower shows nothing after its last column', async ({ page }) => {
  await open(page, 'terminal')
  execFileSync('tmux', ['respawn-pane', '-k', '-t', `=${agents[0].name}:`, `sh -c 'for i in 1 2 3 4 5; do printf "%0180d\\n" $i; done; exec cat'`])
  const longest = async () => Math.max(...(await terminalText(page.locator('.yaco-terminal-xterm').first())).split('\n').map(row => row.length))
  await expect.poll(longest).toBeGreaterThan(150)
  for (const agent of agents.slice(1)) await openBeside(page, agent)
  await expect.poll(() => agents[0].windowSize()).toMatch(/^[45]\dx/)
  await page.waitForTimeout(500)
  expect(await longest()).toBeLessThanOrEqual(Number.parseInt(agents[0].windowSize(), 10))
})

test('the session keys go through the sessions in one tab, and typing keeps it', async ({ page }) => {
  await open(page, 'terminal')
  const input = page.locator('.xterm-helper-textarea:visible')
  const tabs = page.getByTestId('group-tab')
  const first = await tabs.getAttribute('title')
  for (let i = 0; i < 3; i++) {
    const before = await tabs.getAttribute('title')
    await expect(input).toBeFocused()
    await page.keyboard.press('Meta+Control+ArrowDown')
    await expect(tabs).not.toHaveAttribute('title', before!)
    await expect(tabs).toHaveCount(1)
  }
  expect(first).not.toBe(await tabs.getAttribute('title'))
  await expect(input).toBeFocused()
  await page.keyboard.type('hello')
  await page.keyboard.press('Meta+Control+ArrowDown')
  await expect(tabs).toHaveCount(2)
})

test('the active tab is in view when its strip is too narrow for all', async ({ page }) => {
  await open(page, 'terminal')
  for (const agent of agents.slice(1)) {
    await row(page, agent).dblclick()
    await expect(groupTab(page, agent.name)).toBeVisible()
  }
  await page.keyboard.press('Meta+\\')
  await expect(allGroups(page)).toHaveCount(2)
  await page.setViewportSize({ width: 1000, height: 800 })
  for (const agent of agents.slice(0, 3)) {
    await row(page, agent).click()
    await expect(groupTab(page, agent.name)).toHaveAttribute('data-tab-active', 'true')
    await expect(groupTab(page, agent.name)).toBeInViewport({ ratio: 0.9 })
  }
})

/** The strip has the sessions of all projects, so also those of parallel tests. */
async function onlyOwnInBell(page: Page): Promise<void> {
  const own = (feed: { needsYou?: { subject: { project?: string } }[] }) => ({ ...feed, needsYou: feed.needsYou?.filter(({ subject }) => subject.project === project.name) })
  await page.route('**/api/attention/feed*', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: own(await response.json()) })
  })
  await page.routeWebSocket('**/ws/notifications', socket => {
    const server = socket.connectToServer()
    server.onMessage(message => {
      const { event, data } = JSON.parse(String(message))
      socket.send(event === 'attention' ? JSON.stringify({ event, data: JSON.stringify(own(JSON.parse(data))) }) : message)
    })
  })
}

test('Next goes from one that waits to the next one, with the mouse at rest and with its key', async ({ page }) => {
  await onlyOwnInBell(page)
  await open(page, 'terminal')
  const waiting = agents.slice(1)
  for (const agent of waiting) agent.request({ kind: 'command', command: `touch ${agent.name}` } as never)
  const next = page.locator('.next-up')
  await expect(next).toContainText('2 more')
  const box = (await next.boundingBox())!
  await page.mouse.move(box.x + 100, box.y + box.height / 2)
  const shown = async () => (await groupBody(page, 'terminal').count()) && page.locator('[data-testid=group-tab][data-tab-active=true]').getAttribute('title')
  const seen: (string | number | null)[] = []
  for (let left = waiting.length; left > 0; left--) {
    if (left > 1) await page.mouse.click(box.x + 100, box.y + box.height / 2, { delay: 20 })
    else await page.keyboard.press('Meta+Control+0')
    await expect.poll(async () => seen.includes(await shown()) || await shown() === agents[0].name).toBe(false)
    seen.push(await shown())
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(next).toHaveCount(left > 1 ? 1 : 0)
    await page.waitForTimeout(600) // A person needs longer than a double click.
  }
  expect(seen.toSorted()).toEqual(waiting.map(agent => agent.name).toSorted())
})

test('Cmd+K Cmd+Arrow moves the input to the pane beside', async ({ page }) => {
  await open(page, 'chat')
  await openBeside(page, agents[1])
  const input = (at: number) => allGroups(page).nth(at).locator('textarea')
  await input(1).click()
  for (const at of [0, 1]) {
    await page.keyboard.press('Meta+k')
    await page.keyboard.press('Meta+ArrowLeft')
    await expect(input(at)).toBeFocused()
  }
})

test('the place of the reader in a chat stays when its pane gets another width', async ({ page }) => {
  for (let i = 0; i < 60; i++) agents[0].write('assistant', `Paragraph ${i}. ${'Some words to fill the line. '.repeat(20)}`)
  await open(page, 'chat')
  const scroller = page.getByTestId('chat-scroller').first()
  await expect(scroller).toContainText('Paragraph 59')
  await scroller.hover()
  await page.mouse.wheel(0, -1500)
  const atTop = () => scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top
    return [...el.querySelectorAll('[data-block]')].find(block => block.getBoundingClientRect().bottom > top)!.textContent!.slice(0, 13)
  })
  await page.waitForTimeout(500)
  const before = await atTop()
  await openBeside(page, agents[1])
  await openBeside(page, agents[2])
  await expect.poll(atTop).toBe(before)
  await page.waitForTimeout(500)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(atTop).toBe(before)
})

test('a split right after the way to the end stays at the end', async ({ page }) => {
  for (let i = 0; i < 60; i++) agents[0].write('assistant', `Paragraph ${i}. ${'Some words to fill the line. '.repeat(20)}`)
  await open(page, 'chat')
  const scroller = page.getByTestId('chat-scroller').first()
  await scroller.hover()
  await page.mouse.wheel(0, -1500)
  await page.waitForTimeout(500) // The place is saved.
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="chat-scroller"]')!
    el.scrollTop = 0
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', code: 'Backslash', metaKey: true, bubbles: true }))
    }))
  })
  await expect(allGroups(page)).toHaveCount(2)
  await page.waitForTimeout(500)
  expect(await scroller.evaluate(el => Math.round(el.scrollTop))).toBe(0)
})
