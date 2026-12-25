import { test, expect, type Page } from '@playwright/test'
import {
  activityPanel, createFixtureProject, seedSession, seedSessionIdleEvent, selectProject, waitForAppReady,
  type FixtureProject, type SeedSessionOpts,
} from './helpers/workspace'

// 25 sessions of one project: the groups agree with the bell, no row moves below the
// pointer, and the actions of a row are there for the keyboard.

let project: FixtureProject
let names: string[]
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function seed(handle: string, status: SeedSessionOpts['status'], minutes: number, over: Partial<SeedSessionOpts> = {}): string {
  return seedSession({ handle, status, statusEnteredAt: ago(minutes), sessionPath: project.path, spawnedBy: 'user:web', pid: process.pid, ...over })
}

test.beforeEach(async ({ page, request }) => {
  project = await createFixtureProject(request)
  const tag = `${process.pid}${Date.now() % 1e6}` // Two workers can start in the same millisecond.
  const name = (text: string) => `${text}-${tag}`
  const ready = name('ready')
  const readySince = ago(9)
  names = [
    seed(name('asks-new'), 'blocked', 2, { blockReason: 'question', notice: 'Which of the two?' }),
    seed(name('asks-old'), 'blocked', 40, { blockReason: 'permission', notice: 'Bash: npm install' }),
    seed(name('lead'), 'processing', 5),
    seed(name('worker'), 'blocked', 60, { blockReason: 'permission', parentSession: name('lead') }),
    seed(ready, 'idle', 9, { statusEnteredAt: readySince, notice: 'The report is done.' }),
    ...Array.from({ length: 8 }, (_, i) => seed(name(`works-${i}`), 'processing', i)),
    ...Array.from({ length: 12 }, (_, i) => seed(name(`quiet-${String(i).padStart(2, '0')}`), 'idle', 500 + i, { spawnedBy: 'agent' })),
  ]
  seedSessionIdleEvent(project.name, ready, readySince)
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await expect(rows(page)).toHaveCount(25, { timeout: 15_000 })
  await expect(row(page, ready)).toHaveAttribute('data-lines', '2') // The feed is there too: it places the rows.
})

test.afterEach(async () => { await project.dispose() })

const rows = (page: Page) => activityPanel(page).locator('.session-row')
const row = (page: Page, text: string) => rows(page).filter({ hasText: text })
const groups = (page: Page) => activityPanel(page).locator('.session-group')
const order = (page: Page) => rows(page).evaluateAll(all => all.map(el => el.querySelector('[title]')?.getAttribute('title') ?? ''))

test('the numbers of the held keys move nothing in the lists', async ({ page }) => {
  // Not the other projects: parallel tests add and remove them.
  const own = page.locator('button.list-row', { hasText: project.name })
  const boxes = () => own.or(rows(page)).locator('visible=true').evaluateAll(all => all.map(row => {
    const name = row.querySelector('.truncate')!.getBoundingClientRect()
    return [row.textContent!.replace(/^\d/, ''), name.left, name.width, row.getBoundingClientRect().height].join(' ')
  }))
  const before = await boxes()
  for (const [list, keys] of [[own, ['Meta']], [rows(page), ['Meta', 'Control']]] as const) {
    for (const key of keys) await page.keyboard.down(key)
    const number = list.locator('.shortcut-number').first()
    await expect(number).toHaveText(/^[1-9]$/)
    expect(await boxes()).toEqual(before)
    const name = (await list.filter({ has: page.locator('.shortcut-number') }).first().locator('.truncate').first().boundingBox())!
    const box = (await number.boundingBox())!
    expect(box.x + box.width).toBeLessThan(name.x) // It covers no letter.
    for (const key of keys) await page.keyboard.up(key)
    await expect(page.locator('.shortcut-number')).toHaveCount(0)
  }
})

test('the groups say what waits, the oldest first, and agree with the badge of the project', async ({ page }) => {
  await expect(groups(page).first()).toContainText('Needs you')
  const waiting = await groups(page).getByLabel(/^\d+ waiting$/).allTextContents()
  const total = waiting.reduce((sum, text) => sum + Number(text), 0)
  expect(total).toBeGreaterThanOrEqual(3)
  await expect(page.locator('button', { hasText: project.name }).getByText(String(total), { exact: true })).toBeVisible()
  const now = await order(page)
  const at = (text: string) => now.findIndex(title => title.startsWith(text))
  expect(at('asks-old')).toBeLessThan(at('asks-new'))
  expect(at('works-0')).toBeLessThan(at('quiet-00'))
  await expect(row(page, 'asks-old')).toContainText('Needs approval')
  await expect(row(page, 'asks-old')).toContainText('Bash: npm install')
})

test('only a row that is for the user has a second line', async ({ page }) => {
  const lines = async (text: string) => new Set(await row(page, text).evaluateAll(all => all.map(el => el.getAttribute('data-lines'))))
  expect(await lines('works-')).toEqual(new Set(['1']))
  expect(await lines('quiet-')).toEqual(new Set(['1']))
  for (const text of ['asks-new', 'asks-old', 'worker', 'ready']) expect(await lines(text)).toEqual(new Set(['2']))
  // A folded parent says on its second line what its child asks.
  await page.getByRole('button', { name: /^Collapse lead-/ }).click()
  await page.mouse.move(600, 400)
  await expect(row(page, 'lead')).toHaveAttribute('data-lines', '2')
  await expect(row(page, 'lead')).toContainText('Needs approval')
})

test('no row moves while the pointer is on the list', async ({ page }) => {
  const last = names.at(-1)!
  const target = row(page, 'works-3')
  const before = await target.boundingBox()
  await target.hover()
  seedSession({ handle: last, status: 'blocked', blockReason: 'question', statusEnteredAt: ago(0), sessionPath: project.path, spawnedBy: 'user:web', pid: process.pid })
  await expect(row(page, last).getByLabel('blocked: Has a question')).toBeVisible()
  expect(await target.boundingBox()).toEqual(before)
  await expect(rows(page).last()).toContainText(last)

  await page.mouse.move(600, 400)
  await expect.poll(async () => (await order(page)).indexOf(last)).toBeLessThan(5)
})

test('the Tab key reaches pin and kill, and the keyboard uses them', async ({ page, browserName }) => {
  // Safari on the Mac steps over buttons without Option.
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  const actions = row(page, 'quiet-00').locator('.session-actions')
  await expect(actions).toHaveCSS('opacity', '0')
  await actions.getByRole('button', { name: /^Pin / }).focus()
  await page.keyboard.press(tab)
  await expect(actions.getByRole('button', { name: /^Kill session/ })).toBeFocused()
  await expect(actions).toHaveCSS('opacity', '1')
  await page.keyboard.press(`Shift+${tab}`)
  await page.keyboard.press('Enter')
  await expect(groups(page).first()).toContainText('Pinned')
  await expect(rows(page).first()).toContainText('quiet-00')
})

test('Quiet folds, and stays folded after a reload', async ({ page }) => {
  await page.getByRole('button', { name: 'Quiet sessions' }).click()
  await expect(row(page, 'quiet-')).toHaveCount(0)
  await page.reload()
  await waitForAppReady(page)
  await expect(row(page, 'works-0')).toBeVisible()
  await expect(row(page, 'quiet-')).toHaveCount(0)
})

test('the worktree marks stand in one column in front of the provider, and a long name keeps to its place', async ({ page }) => {
  const long = 'a-worktree-with-a-very-long-name'
  const longSession = 'a-session-with-a-name-that-is-longer-than-the-line'
  const worktrees: Record<string, string> = { 'works-0': 'agent-flow', 'works-1': long, 'works-2': 'works-2', 'quiet-00': long, 'quiet-01': long }
  await page.route(/\/api\/sessions\?/, async (route) => {
    const response = await route.fetch()
    const all = await response.json() as { name: string }[]
    await route.fulfill({ response, json: all.map(session => ({ ...session, name: session.name.startsWith('quiet-01-') ? longSession : session.name, worktree: worktrees[session.name.replace(/-\d+$/, '')] ?? null, summary: 'A long summary that has no room in a narrow panel, so it is cut' })) })
  })
  await page.reload()
  const icons = activityPanel(page).locator('[aria-label^="worktree "]')
  await expect(icons).toHaveCount(5)
  const lefts = await icons.evaluateAll(all => all.map(el => Math.round(el.getBoundingClientRect().left)))
  expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1)
  await expect(row(page, 'works-0').getByTitle('agent-flow')).toHaveText('agent-flow')
  await expect(row(page, 'works-2').getByTitle('works-2', { exact: true })).toHaveText('')
  const cut = (text: string, part: string) => row(page, text).locator(part).first().evaluate(el => el.scrollWidth - el.clientWidth)
  const [sessionName, worktreeName] = ['.truncate', '.session-place .truncate']
  // The worktree gives way to the session, and the summary to both.
  for (const text of ['works-0', 'works-1', 'works-3']) expect(await cut(text, sessionName)).toBe(0)
  expect(await cut('works-1', worktreeName)).toBeGreaterThan(0)
  expect(await cut(longSession, sessionName)).toBeGreaterThan(0)
  expect(await row(page, longSession).locator(worktreeName).evaluate(el => el.clientWidth)).toBe(0)
  for (const text of ['works-1', longSession]) {
    const title = (await row(page, text).locator(sessionName).first().boundingBox())!
    expect(title.x + title.width).toBeLessThanOrEqual((await row(page, text).getByTitle(long).boundingBox())!.x)
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
