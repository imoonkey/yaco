import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// What a phone user must not lose when the phone turns or another pane opens, and what
// must stay in reach.

const LANDSCAPE = { width: 844, height: 390 }

test.use(DEVICES.phone)
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

let projects: FixtureProject[] = []
let session: FakeSession
test.beforeEach(async ({ request }) => {
  projects = [await createFixtureProject(request)]
  session = new FakeSession(projects[0]!, 'claude')
  for (let i = 0; i < 40; i++) {
    session.write('user', `Prompt ${i}`)
    session.write('assistant', `Answer ${i}\n\n${'A line of it\n\n'.repeat(3 + (i % 5) * 3)}`)
  }
})
test.afterEach(async () => {
  try { session.dispose() } finally { await Promise.all(projects.map(project => project.dispose())) }
})

const pane = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const scroller = (page: Page) => page.getByTestId('chat-scroller')
const answer = (page: Page, n: number) => scroller(page).getByText(`Answer ${n}`, { exact: true })
const topOf = async (page: Page, n: number) => (await answer(page, n).boundingBox())!.y

/** Scroll as a finger does, until `n` is in the upper part of the screen. */
async function readAt(page: Page, n: number): Promise<number> {
  await expect(async () => {
    await scroller(page).evaluate(el => { el.scrollTop -= 400 })
    await expect(answer(page, n)).toBeInViewport({ timeout: 100 })
  }).toPass({ intervals: [100] })
  await page.waitForTimeout(300) // The rows that came into view have their height.
  return topOf(page, n)
}

test('the chat is where the user read it after another pane was open', async ({ page }) => {
  await openChat(page, projects[0]!, session, 'phone')
  const before = await readAt(page, 20)
  await pane(page, 'Browse').click()
  await expect(scroller(page)).toHaveCount(0)
  session.write('assistant', 'Written while away')
  await pane(page, 'Terminal').click()
  await expect(answer(page, 20)).toBeInViewport()
  expect(Math.abs(await topOf(page, 20) - before)).toBeLessThan(3)
  await page.getByRole('button', { name: 'New messages' }).click()
  await expect(scroller(page).getByText('Written while away')).toBeInViewport()

  await pane(page, 'Browse').click()
  await pane(page, 'Terminal').click()
  await expect(scroller(page).getByText('Written while away')).toBeInViewport()
})

test('the tap on a notification shows the end of a chat that was left further up', async ({ page, request }) => {
  const other = await createFixtureProject(request)
  projects.push(other)
  const tap = (project = projects[0]!.name, name = session.name) => page.evaluate(data => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data })), {
    type: 'open-session', project, session: name,
  })
  await openChat(page, projects[0]!, session, 'phone')
  // A toast of a session of another spec can be over the project.
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
  await readAt(page, 20)
  await tap()
  await expect(answer(page, 39)).toBeInViewport()

  // With a draft the list gets lower after it is there, and its place is set again.
  await page.getByRole('textbox', { name: 'Message' }).fill('one\ntwo\nthree')
  await readAt(page, 20)
  await pane(page, 'Browse').click()
  await selectProject(page, other.name)
  await expect(page.getByText(session.name, { exact: true })).toHaveCount(0)
  await tap()
  await expect(answer(page, 39)).toBeInViewport()

  // The project is left with the chat on the screen, so the chat is there before the jump.
  await readAt(page, 20)
  await tap(other.name, 'ended')
  await expect(page.getByTestId('chat-view')).toHaveCount(0)
  await tap()
  await expect(answer(page, 39)).toBeInViewport()
})

test('a turn of the phone keeps the chat and the keyboard', async ({ page }) => {
  await openChat(page, projects[0]!, session, 'phone')
  await readAt(page, 30)
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.focus()
  await scroller(page).evaluate(el => { el.dataset.same = 'yes' })
  for (const size of [LANDSCAPE, DEVICES.phone.viewport]) {
    await page.setViewportSize(size)
    await expect(page.getByRole('button', { name: /navigation/ })).toHaveCount(size === LANDSCAPE ? 1 : 0)
    await expect(scroller(page)).toHaveAttribute('data-same', 'yes')
    await expect(input).toBeFocused()
    expect(await scroller(page).evaluate(el => el.scrollTop)).toBeLessThan(-100)
  }
})

test('a diff is where the user read it after another pane was open', async ({ page }) => {
  const { path } = projects[0]!
  const git = (...args: string[]) => execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  const text = (word: string) => Array.from({ length: 200 }, (_, i) => (i > 80 && i < 120 ? `same ${i}` : `${word} ${i}`)).join('\n')
  writeFileSync(join(path, 'long.txt'), text('old'))
  git('add', 'long.txt')
  git('commit', '-qm', 'long')
  writeFileSync(join(path, 'long.txt'), text('new'))
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, projects[0]!.name)
  await expect(page.getByText('long.txt')).toHaveCount(2) // In the explorer and in the changes.
  await page.getByText('long.txt').last().click()
  const diff = page.getByTestId('diff-scroller')
  await page.getByRole('button', { name: 'Next change' }).click()
  await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()
  const top = () => diff.evaluate(el => el.scrollTop)
  let read = 0
  await expect(async () => { // The end of the smooth scroll.
    read = await top()
    expect(read).toBeGreaterThan(500)
    await page.waitForTimeout(300)
    expect(await top()).toBe(read)
  }).toPass()
  await pane(page, 'Browse').click()
  await expect(diff).toHaveCount(0)
  await pane(page, 'Editor').click()
  await expect.poll(top).toBe(read)
  await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()

  // Another text of the same diff starts at its top.
  await pane(page, 'Browse').click()
  writeFileSync(join(path, 'long.txt'), text('newer'))
  await page.waitForTimeout(1500)
  await pane(page, 'Editor').click()
  await expect(diff.getByText('newer 0', { exact: true })).toBeInViewport()
})

test('the sessions stay in reach with many projects in landscape, and a tap on Kill asks first', async ({ page, request }) => {
  for (let i = 0; i < 13; i++) projects.push(await createFixtureProject(request))
  // Other specs add and remove projects at the same time, and each has a row here.
  const names = projects.map(project => project.name)
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch()
    const all = await response.json() as { name: string }[]
    await route.fulfill({ response, json: all.filter(({ name }) => names.includes(name)) })
  })
  await page.setViewportSize(LANDSCAPE)
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, projects[0]!.name)
  const row = page.getByText(session.name, { exact: true })
  await expect(row).toBeInViewport({ ratio: 1 })

  const browse = page.getByTestId('mobile-browse')
  const scrolled = await browse.evaluate((el) => { el.scrollTop = 24; return el.scrollTop })
  expect(scrolled).toBe(24)
  await row.click()
  await expect(browse).toHaveCount(0)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await pane(page, 'Browse').click()
  await expect.poll(() => browse.evaluate(el => el.scrollTop)).toBe(scrolled)

  const kill = async () => {
    await row.dispatchEvent('contextmenu', { clientX: 120, clientY: 300 })
    await page.getByRole('menuitem', { name: 'Kill' }).tap()
  }
  await kill()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(session.name)
  await dialog.getByRole('button', { name: 'Cancel' }).tap()
  await expect(dialog).toHaveCount(0)
  await expect(row).toBeVisible()
  const closed: string[] = []
  await page.route(`**/api/sessions/${session.name}/close`, (route) => {
    closed.push(route.request().method())
    return route.fulfill({ json: { ok: true } })
  })
  await kill()
  await dialog.getByRole('button', { name: 'Kill', exact: true }).tap()
  await expect.poll(() => closed).toEqual(['POST'])
})

test('a notification of a session that has ended says so', async ({ page }) => {
  await page.goto(`/?${new URLSearchParams({ project: projects[0]!.name, session: 'gone-1' })}`)
  await expect(page.getByText('Cannot find the session gone-1')).toBeVisible({ timeout: 15_000 })
})
