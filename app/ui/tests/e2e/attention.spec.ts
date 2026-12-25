import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import {
  createFixtureProject,
  selectProject,
  waitForAppReady,
  seedSession,
  seedSessionIdleEvent,
  type FixtureProject,
} from './helpers/workspace'

// E2E for the redesigned attention surfaces (eng-design §9/§10, T8/T9). These
// exercise the SERVER attention projection end-to-end against real on-disk
// state — not a route mock: each spec seeds session state files + the durable
// event log into the ephemeral YACO_HOME the isolated server binds, registers
// the fixture project, then loads the app. The cold `/api/sessions` +
// `/api/attention/feed` fetches on mount project the seeded snapshot, so the
// assertions cover the full read path (state files → projector → rendered DOM)
// with no dependence on live-edge / SSE timing.
//
// The unit + projection tests already pin the projector logic; these specs are
// about the RENDERED surfaces (the mark of a crash, the bell's Needs-you/Ready
// sections, the owned-idle "Your turn" mark).

let provisioned: FixtureProject[] = []

test.afterEach(async () => {
  const all = provisioned
  provisioned = []
  await Promise.all(all.map((f) => f.dispose().catch(() => undefined)))
})

/** Provision an isolated fixture project and track it for teardown. Seeding
 *  happens BEFORE navigation so the initial fetches see it (deterministic). */
async function fixture(request: APIRequestContext): Promise<FixtureProject> {
  const project = await createFixtureProject(request)
  provisioned.push(project)
  return project
}

/** Load the app and select the seeded project. Sessions + the attention feed
 *  fetch on mount, so the seeded snapshot is rendered without extra steps. */
async function loadProject(page: Page, project: FixtureProject): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
}

test.describe('Attention surfaces', () => {
  test('a crashed session renders the mark and the text "Crashed (exit N)"', async ({ page, request }) => {
    const project = await fixture(request)
    const handle = `crashy-${Date.now()}`
    seedSession({
      pid: process.pid,
      handle,
      sessionPath: project.path,
      status: 'crashed',
      exitCode: 2,
      statusEnteredAt: new Date().toISOString(),
      spawnedBy: 'user:web',
    })

    await loadProject(page, project)

    await expect(page.getByText(handle).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('span[aria-label="Crashed (exit 2)"]')).toBeVisible()

    // The row says it in words too.
    await expect(page.getByText('Crashed (exit 2)').first()).toBeVisible()
  })

  test('the notification bell shows the sections "Needs you" (crashed) and "Your turn"', async ({ page, request }) => {
    const project = await fixture(request)
    const enteredAt = new Date().toISOString()

    // A crashed session → critical ACT → "Needs you".
    const crashed = `bell-crash-${Date.now()}`
    seedSession({
      pid: process.pid,
      handle: crashed,
      sessionPath: project.path,
      status: 'crashed',
      exitCode: 3,
      statusEnteredAt: enteredAt,
      spawnedBy: 'user:web',
    })

    // An owned-idle session WITH a durable session_idle event → unacked REVIEW
    // → "Ready" ("Your turn"). Seed the event byte-shaped as the engine writes
    // it so the projector emits the Ready item from the cold feed.
    const idle = `bell-idle-${Date.now()}`
    seedSession({
      pid: process.pid,
      handle: idle,
      sessionPath: project.path,
      status: 'idle',
      statusEnteredAt: enteredAt,
      spawnedBy: 'user:web',
    })
    seedSessionIdleEvent(project.name, idle, enteredAt)

    await loadProject(page, project)
    // Wait for the rows to confirm the snapshot reached the client.
    await expect(page.getByText(crashed).first()).toBeVisible({ timeout: 15_000 })

    // Open the bell (top-bar, desktop). The badge count is non-zero (2 actionable).
    const bell = page.getByRole('button', { name: 'Notifications', exact: true })
    await expect(bell).toBeVisible()
    await bell.click()

    // The panel is a DialogShell with section headers (exact match so the
    // labels never collide with row text). The attention feed is GLOBAL (not
    // project-scoped), so parallel specs may seed their own items — assert on
    // THIS run's unique `project / handle` location rows, not on global counts.
    await expect(page.getByText('Needs you', { exact: true })).toBeVisible({ timeout: 10_000 })

    // Scope to the panel (the bell dropdown is the only 340px-wide rounded card)
    // so we don't match the sidebar chips with the same text.
    const panel = page.locator('.rounded-xl.w-\\[340px\\]')
    await expect(panel).toBeVisible()
    await expect(panel.locator('div.sticky').filter({ hasText: 'Your turn' })).toBeVisible()

    // Match the LEAF row container (NotificationPanel `Row`: `list-row`),
    // never a bare `div`. The feed is GLOBAL, so a sibling
    // spec's Recent item ("Your turn", different location) coexists in the
    // panel; filtering on a bare `div` resolves to an ancestor that wraps BOTH
    // rows and the title assertion then matches 2 "Your turn" spans. The row
    // class pins to exactly one item, and the handle is unique to this run's
    // fixture (it carries `Date.now()`), so each assertion is scoped to THIS
    // spec's seeded items. The row renders the handle as its identity line, with
    // the project + time as faint meta — match on the handle, not a location.
    const row = (handleText: string) =>
      panel.locator('div.list-row').filter({ hasText: handleText }).first()

    // The crashed item: title "Crashed (exit 3)".
    const crashedRow = row(crashed)
    await expect(crashedRow).toBeVisible()
    await expect(crashedRow.getByText('Crashed (exit 3)')).toBeVisible()

    // The idle item: title "Your turn".
    const readyRow = row(idle)
    await expect(readyRow).toBeVisible()
    await expect(readyRow.getByText('Your turn', { exact: true })).toBeVisible()
  })

  test('the notification bell shows line-2 content (the captured notice), not the location template', async ({ page, request }) => {
    const project = await fixture(request)
    // A blocked session carries its captured question as the line-2 notice. The
    // bell row reads it from the LIVE snapshot (needsYou is derived live), so no
    // durable event is needed — the cold feed projects it straight from the
    // seeded state file (state file → readSessions → projector lineTwo → DOM).
    const handle = `asker-${Date.now()}`
    const question = 'Ship v1 or wait for review?'
    seedSession({
      pid: process.pid,
      handle,
      sessionPath: project.path,
      status: 'blocked',
      blockReason: 'question',
      statusEnteredAt: new Date().toISOString(),
      spawnedBy: 'user:web',
      notice: question,
    })

    await loadProject(page, project)
    await expect(page.getByText(handle).first()).toBeVisible({ timeout: 15_000 })

    const bell = page.getByRole('button', { name: 'Notifications', exact: true })
    await bell.click()
    await expect(page.getByText('Needs you', { exact: true })).toBeVisible({ timeout: 10_000 })

    const panel = page.locator('.rounded-xl.w-\\[340px\\]')
    const row = panel.locator('div.list-row').filter({ hasText: handle }).first()
    await expect(row).toBeVisible()
    // Title is the state; line-2 is the captured content (the state, then the notice),
    // NOT the old redundant `project / name` location template.
    await expect(row.getByText('Has a question', { exact: true })).toBeVisible()
    await expect(row).toContainText(`Has a question ${question}`)
    await expect(row).not.toContainText(`${project.name} / ${handle} ${question}`)
  })

  test('on a touch screen the dismiss button of the bell is large and does not open the row', async ({ browser, baseURL, request }) => {
    const project = await fixture(request)
    const handle = `touch-${Date.now()}`
    seedSession({
      handle, sessionPath: project.path, status: 'blocked', blockReason: 'question',
      statusEnteredAt: new Date().toISOString(), spawnedBy: 'user:web', notice: 'Ship it now? '.repeat(12), pid: process.pid,
    })
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    try {
      // The bell shows the sessions of all tests: without live updates its rows stay in place.
      await context.routeWebSocket(/\/ws\/notifications/, () => {})
      const page = await context.newPage()
      await page.goto('/')
      await waitForAppReady(page)
      await page.addStyleTag({ content: '[data-sonner-toaster] { display: none }' })
      await page.getByRole('button', { name: 'Notifications', exact: true }).first().tap()
      const row = page.locator('div.notif-row').filter({ hasText: handle })
      const dismiss = row.getByRole('button', { name: 'Dismiss' })
      await expect(dismiss).toBeVisible({ timeout: 10_000 })
      const box = (await dismiss.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThan(35)
      // The text of the row is below the button; its lower edge must work too.
      await dismiss.tap({ position: { x: 18, y: 33 } })
      await expect(dismiss).toHaveCount(0)
      await expect(page.locator('.rounded-xl.w-\\[340px\\]')).toBeVisible()
    } finally {
      await context.close()
    }
  })

  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) test(`on a phone of ${viewport.width} px a toast does not cover the open bell`, async ({ browser, baseURL, request }) => {
    const project = await fixture(request)
    const handle = `toast-${Date.now()}`
    const context = await browser.newContext({ baseURL, viewport, hasTouch: true, isMobile: true })
    try {
      // In its own project: another test that removes the open project would close the bell.
      await context.addInitScript((name) => localStorage.setItem('yaco-ui-state', JSON.stringify({ project: name })), project.name)
      const page = await context.newPage()
      await page.goto('/')
      await waitForAppReady(page)
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: handle })
      const seed = () => seedSession({
        handle, sessionPath: project.path, status: 'blocked', blockReason: 'question',
        statusEnteredAt: new Date().toISOString(), spawnedBy: 'user:web', notice: 'Now?', pid: process.pid,
      })
      const bell = page.getByRole('button', { name: 'Notifications', exact: true }).first()
      const panel = page.locator('.rounded-xl.w-\\[340px\\]')
      seed()
      await expect(toast).toBeVisible({ timeout: 15_000 })
      // The toast that is there already moves away too.
      await bell.tap()
      await expect(panel).toBeVisible()
      await expect.poll(async () => {
        const [p, t] = [await panel.boundingBox(), await toast.boundingBox()]
        if (!p || !t) return false
        const apart = t.y >= p.y + p.height || t.x + t.width <= p.x || t.x >= p.x + p.width
        return apart && t.x >= 0 && t.y + t.height <= viewport.height
      }, { timeout: 3_000 }).toBe(true)
    } finally {
      await context.close()
    }
  })

  test('an unread answer stays while the session works, and the text of an idle session waits for its agents', async ({ page, request }) => {
    const project = await fixture(request)
    const run = Date.now()
    const at = (minutesAgo: number) => new Date(run - minutesAgo * 60_000).toISOString()
    const seed = (handle: string, status: 'idle' | 'processing', enteredAt: string, parentSession?: string) => seedSession({
      pid: process.pid,
      handle, sessionPath: project.path, status, statusEnteredAt: enteredAt, userAt: at(9),
      ...(parentSession ? { spawnedBy: 'agent' as const, parentSession } : { spawnedBy: 'user:web' as const }),
    })
    const [works, waits, over] = [`works-${run}`, `waits-${run}`, `over-${run}`]
    seed(works, 'processing', at(2))
    seedSessionIdleEvent(project.name, works, at(5), { userAt: at(9), notice: 'The answer.' })
    // The answer, then a report. One has an agent that still works, the other one does not.
    for (const handle of [waits, over]) {
      seed(handle, 'idle', at(3))
      seedSessionIdleEvent(project.name, handle, at(8), { userAt: at(9), notice: 'Started.' })
      seedSessionIdleEvent(project.name, handle, at(3), { userAt: at(9), notice: 'A report.' })
    }
    seed(`agent-${run}`, 'processing', at(4), waits)
    seed(`rests-${run}`, 'idle', at(4), over)

    await loadProject(page, project)
    await page.getByRole('button', { name: 'Notifications', exact: true }).click()
    const rows = page.locator('.rounded-xl.w-\\[340px\\] div.list-row')
    await expect(rows.filter({ hasText: works }).first()).toContainText('Replied The answer.')
    await expect(rows.filter({ hasText: over }).first()).toContainText('Your turn A report.')
    await expect(rows.filter({ hasText: waits }).first()).toContainText('Replied Started.')
  })

  test('an owned-idle leaf shows the mark "Your turn"; a delegated-idle leaf does not', async ({ page, request }) => {
    const project = await fixture(request)
    const enteredAt = new Date().toISOString()

    // OWNED idle (user:web-spawned) + its session_idle event → Ready → mark.
    const owned = `owned-${Date.now()}`
    seedSession({
      pid: process.pid,
      handle: owned,
      sessionPath: project.path,
      status: 'idle',
      statusEnteredAt: enteredAt,
      spawnedBy: 'user:web',
    })
    seedSessionIdleEvent(project.name, owned, enteredAt)

    // DELEGATED idle (agent-spawned) + its session_idle event → FYI only (the
    // projector classifies it DELEGATED and keeps it OUT of Ready), so NO mark.
    const delegated = `delegated-${Date.now()}`
    seedSession({
      pid: process.pid,
      handle: delegated,
      sessionPath: project.path,
      status: 'idle',
      statusEnteredAt: enteredAt,
      spawnedBy: 'agent',
      parentSession: owned,
    })
    seedSessionIdleEvent(project.name, delegated, enteredAt)

    await loadProject(page, project)
    await expect(page.getByText(owned).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(delegated).first()).toBeVisible()

    // Exactly ONE "Your turn" mark exists — the owned leaf's. The delegated leaf
    // (FYI) shows none. Assert the count is 1 and it belongs to the owned row.
    const marks = page.locator('span[aria-label="Your turn"]')
    await expect(marks).toHaveCount(1)

    // The mark sits in the owned session's row, not the delegated one. The row
    // is the SessionItem container that holds the handle text.
    const ownedRow = page.locator('div').filter({ hasText: owned }).filter({ has: marks }).first()
    await expect(ownedRow).toBeVisible()

    // An ack from another device clears it here, without a reload.
    const ack = await request.post('/api/attention/ack', { data: { scope: 'session', project: project.name, key: owned } })
    expect(ack.status()).toBe(204)
    await expect(marks).toHaveCount(0)
  })

  test('sessions at the usage limit say so in the list, and one row of the bell continues all', async ({ page, request }) => {
    const project = await fixture(request)
    const id = Date.now()
    const notice = `You've hit your weekly limit · resets Dec 26, 4pm (${id})`
    const names = ['lead', 'worker', 'review'].map((name) => `${name}-${id}`)
    names.forEach((handle, i) => {
      const statusEnteredAt = new Date(id + i * 1000).toISOString()
      seedSession({
        pid: process.pid, handle, sessionPath: project.path, status: 'idle', idleReason: 'limit', statusEnteredAt, notice,
        ...(i > 0 ? { spawnedBy: 'agent', parentSession: names[0] } : { spawnedBy: 'user:web' }),
      })
    })
    const asked: unknown[] = []
    await page.route('**/api/sessions/continue-stopped', async (route) => {
      asked.push(route.request().postDataJSON())
      await route.fulfill({ json: {} })
    })

    await loadProject(page, project)
    await expect(page.locator('.session-row').getByLabel('Usage limit')).toHaveCount(3, { timeout: 15_000 })
    await expect(page.locator('span[aria-label="Your turn"]')).toHaveCount(0)

    await page.getByRole('button', { name: 'Notifications', exact: true }).click()
    const row = page.locator('.notif-row').filter({ hasText: notice })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('3 sessions stopped')
    await row.getByRole('button', { name: 'Continue all' }).click()
    await expect.poll(() => asked).toEqual([{ sessions: names }])
  })
})
