import { test, expect, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat } from './helpers/chat'
import { createFixtureProject, seedSession, type FixtureProject } from './helpers/workspace'

// On a phone a notice of another session is one line that covers no control of the pane, and it
// goes by itself.

test.use(DEVICES.phone)
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('')

let project: FixtureProject
let other: FixtureProject
let session: FakeSession
let asked = 0
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request, {
    files: { 'a.txt': lines(60), 'b.txt': lines(60) },
    tasks: { one: { parent: null, depends: [], state: 'ready', workset: 'active', title: 'Task one', description: 'Do it.\n\n'.repeat(30), acceptCriteria: ['ships'], worktree: null } },
  })
  other = await createFixtureProject(request)
  for (const file of ['a.txt', 'b.txt']) writeFileSync(join(project.path, file), lines(60).replace('line 9\n', 'line nine\n'))
  session = new FakeSession(project, 'claude')
  session.write('user', 'Look at a.txt')
  for (let i = 0; i < 20; i++) session.write('assistant', `Reply ${i}`)
})
test.afterEach(async () => {
  session?.dispose()
  await Promise.all([project?.dispose(), other?.dispose()])
})

const notice = (page: Page) => page.locator('[data-testid="mobile-notice"], [data-sonner-toast]')
const ask = (): string => {
  const handle = `asks-${other.name.slice(-5)}-${++asked}`
  seedSession({
    handle, sessionPath: other.path, status: 'blocked', blockReason: 'question', statusEnteredAt: new Date().toISOString(),
    spawnedBy: 'user:web', notice: 'Which tone do you want for the headline: plain, warm or bold? I need it for three pages.', pid: process.pid,
  })
  return handle
}
/** The controls that a tap in their middle does not reach because of a notice, but for the name of
 * the session: its row is the place of the notice, and the list that it opens is in Browse too. */
const covered = (page: Page) => page.evaluate(() => [...document.querySelectorAll('button:not([title="Other sessions"]), textarea, input')].flatMap((el) => {
  const box = el.getBoundingClientRect()
  const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
  const over = top?.closest('[data-testid="mobile-notice"], [data-sonner-toast]')
  return over && over !== el ? [el.getAttribute('aria-label') ?? el.textContent] : []
}))

test('a notice covers no control of a chat, a diff or the terminal', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  const seen = async () => {
    const handle = ask()
    const line = notice(page).filter({ hasText: handle })
    await expect(line).toBeVisible({ timeout: 15_000 })
    expect(await covered(page)).toEqual([])
    expect((await line.boundingBox())!.height).toBeLessThanOrEqual(36)
  }
  await seen()
  await page.getByRole('button', { name: 'Show terminal' }).tap()
  await seen()
  await page.getByRole('button', { name: 'Show chat' }).tap()
  await page.getByRole('button', { name: 'Browse', exact: true }).tap()
  await page.getByTestId('git-change-item').first().tap()
  await expect(page.getByTestId('diff-scroller')).toContainText('line nine')
  await seen()
})

test('a notice goes also when the last tap was at its place, and a tap opens its session', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  for (const [x, y] of [[16, 60], [150, 110]] as const) { // The icon beside the name is no control.
    await page.touchscreen.tap(x, y)
    await page.mouse.move(x, y)
    const handle = ask()
    const line = notice(page).filter({ hasText: handle })
    await expect(line).toBeVisible({ timeout: 15_000 })
    await expect(line).toHaveCount(0, { timeout: 8000 })
  }
  const handle = ask()
  await notice(page).filter({ hasText: handle }).tap({ timeout: 15_000 })
  await expect(page.getByTestId('chat-view')).toBeVisible()
  // In the title of the pane, or in the bell when a notice of another test shares the line.
  await expect(page.getByText(handle, { exact: true }).first()).toBeVisible()
})

test('a notice is over the sheet of a task and over a dialog, and at the end of a scrolled Browse', async ({ page }) => {
  await openChat(page, project, session, 'phone')
  /** What a tap in the middle of the notice reaches is the notice. */
  const onTop = async () => {
    const handle = ask()
    const line = notice(page).filter({ hasText: handle }).last()
    await expect(line).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => line.evaluate(el => {
      const box = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })).toBe(true)
    return line
  }
  await page.getByRole('button', { name: 'Tasks', exact: true }).tap()
  await page.locator('[data-task-id="one"]').first().tap()
  await expect(page.getByRole('complementary', { name: 'Task details' })).toBeVisible()
  await onTop()
  await page.goBack()

  await page.getByRole('button', { name: 'Browse', exact: true }).tap()
  await page.setViewportSize({ width: 844, height: 390 })
  await page.getByTestId('mobile-browse').evaluate(el => { el.scrollTop = 150 })
  expect((await (await onTop()).boundingBox())!.y).toBeGreaterThan(300)
  await page.setViewportSize({ width: 390, height: 844 })

  await page.getByRole('button', { name: 'Schedules', exact: true }).tap()
  await expect(page.getByRole('dialog')).toBeVisible()
  await onTop()
})
