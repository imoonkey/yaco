import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createWorktreeFixture, requireEphemeralHome, seedSession, selectProject, type FixtureProject } from './helpers/workspace'

async function fetchTasks(page: Page, projectName: string) {
  return page.evaluate(async (name: string) => {
    const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
    return res.json() as Promise<{ tasks: Record<string, unknown> }>
  }, projectName)
}

// Each test provisions its own isolated git project (unique per run) with a task
// graph that exposes three worktree shapes. The phantom `worktree-qa` fixture this
// replaces was never registered in `~/.yaco`, so these specs round-tripped nothing.
test.describe('Worktree features', () => {
  let fixture: FixtureProject

  test.beforeEach(async ({ page, request }) => {
    fixture = await createWorktreeFixture(request)
    await page.goto('/')
    await expect(page.locator('button', { hasText: fixture.name })).toBeVisible({ timeout: 10_000 })
  })

  test.afterEach(async () => {
    await fixture?.dispose()
  })

  test('task API returns worktreeStatus for tasks with worktree field', async ({ page }) => {
    await selectProject(page, fixture.name)
    const { tasks } = await fetchTasks(page, fixture.name)

    // auth-v2 has a worktree that exists on disk — should be active
    const authTask = tasks['auth-v2'] as Record<string, unknown>
    expect(authTask).toBeTruthy()
    expect(authTask.worktree).toBe('auth-v2')
    const authStatus = authTask.worktreeStatus as Record<string, unknown>
    expect(authStatus).toBeTruthy()
    expect(authStatus.active).toBe(true)
    expect(authStatus.branch).toBe('task/auth-v2')
    // auth-v2 has a dirty file (wip.txt)
    expect(authStatus.dirty).toBe(true)
    // auth-v2 has 1 commit ahead of main
    expect(authStatus.ahead).toBeGreaterThanOrEqual(1)

    // perf-cache worktree exists on disk — should be active, clean
    const perfTask = tasks['perf-cache'] as Record<string, unknown>
    expect(perfTask).toBeTruthy()
    expect(perfTask.worktree).toBe('perf-cache')
    const perfStatus = perfTask.worktreeStatus as Record<string, unknown>
    expect(perfStatus).toBeTruthy()
    expect(perfStatus.active).toBe(true)
    expect(perfStatus.dirty).toBe(false)

    // ui-cleanup has no worktree — should not have worktreeStatus
    const uiTask = tasks['ui-cleanup'] as Record<string, unknown>
    expect(uiTask).toBeTruthy()
    expect(uiTask.worktree).toBeNull()
    expect(uiTask.worktreeStatus).toBeUndefined()
  })

  // Worktree selection moved from the ProjectList sub-list to a HEADER-TOGGLED picker
  // inside the File Explorer panel, mirroring the Changes "Compare ref" mode (design
  // §P2…§P2e): a GitBranch toggle in the Files header reveals the worktree list INLINE in
  // the panel body (an accent box that pushes the tree down — NOT a floating dropdown);
  // selecting re-roots the explorer AND closes; when a NON-DEFAULT worktree is active a
  // persistent indicator box shows it at all times, with an X that REMOVES it (→ primary).
  // These specs drive those REAL affordances — the toggle, the list rows, the indicator,
  // and its X — and assert the observable outcome (the listed worktrees, the explorer
  // re-rooting, the indicator appearing/clearing).
  const worktreeToggle = (page: Page) => page.getByLabel('Select worktree')
  const worktreeList = (page: Page) => page.getByRole('listbox', { name: 'Worktrees' })
  const worktreeIndicator = (page: Page) => page.getByRole('button', { name: /^Worktree: / })
  async function openWorktreePicker(page: Page) {
    await expect(worktreeToggle(page)).toBeVisible({ timeout: 10_000 })
    await worktreeToggle(page).click()
    await expect(worktreeList(page)).toBeVisible({ timeout: 5_000 })
  }

  test('the Files header toggle reveals an INLINE list of every git worktree (hidden by default)', async ({ page }) => {
    await selectProject(page, fixture.name)

    // HIDDEN by default: the toggle is in the header, but the list is not rendered
    // until it is clicked.
    await expect(worktreeToggle(page)).toBeVisible({ timeout: 10_000 })
    await expect(worktreeList(page)).toHaveCount(0)

    await openWorktreePicker(page)
    const list = worktreeList(page)
    // INLINE, not a floating overlay: the list renders in the panel flow (no role=dialog
    // popup like the old DialogShell dropdown).
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // git-sourced list: both linked worktrees by branch, plus the primary chip.
    await expect(list.getByText('task/auth-v2', { exact: true })).toBeVisible({ timeout: 10_000 })
    await expect(list.getByText('task/perf-cache', { exact: true })).toBeVisible()
    await expect(list.getByText('primary', { exact: true })).toBeVisible()

    // The relabeled toggle closes the list without selecting — the list closes, the
    // toggle resets (there is no separate header X; removal lives on the body indicator).
    await page.getByLabel('Hide worktree picker').click()
    await expect(worktreeList(page)).toHaveCount(0)
    await expect(worktreeToggle(page)).toBeVisible()
  })

  test('the list says which worktree is merged and where a session works', async ({ page }) => {
    // main moves on, so it has all commits of perf-cache and more.
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'later'], { cwd: fixture.path })
    const handle = seedSession({
      handle: `wt-worker-${fixture.name}`,
      sessionPath: join(fixture.path, '.yaco/worktrees/perf-cache'),
      status: 'idle',
      statusEnteredAt: new Date().toISOString(),
    })
    const stateFile = join(requireEphemeralHome(), 'sessions', `${handle}.json`)
    const row = (branch: string) => worktreeList(page).getByRole('option').filter({ hasText: branch })
    try {
      await selectProject(page, fixture.name)
      await openWorktreePicker(page)
      await expect(row('task/perf-cache').getByTitle(`Sessions: ${handle}`)).toBeVisible({ timeout: 10_000 })
      await expect(row('task/perf-cache').getByText('merged', { exact: true })).toHaveCount(0)

      // The session ends: now nothing works there, and the branch is merged.
      rmSync(stateFile)
      await page.reload()
      await selectProject(page, fixture.name)
      await openWorktreePicker(page)
      await expect(row('task/perf-cache').getByText('merged', { exact: true })).toBeVisible({ timeout: 10_000 })
      await expect(row('task/auth-v2').getByText('merged', { exact: true })).toHaveCount(0)
    } finally {
      rmSync(stateFile, { force: true })
    }
  })

  test('selecting a worktree in the Files panel re-roots the file explorer AND closes the picker', async ({ page }) => {
    await selectProject(page, fixture.name)
    await openWorktreePicker(page)

    // Pick the auth-v2 worktree. Its tree contains `wip.txt` (untracked at the
    // worktree root) which exists ONLY in that worktree — asserting on it proves
    // the click actually re-rooted the explorer (a `src/` check would pass either
    // way). Selecting also closes the picker (mirrors Compare ref's exit).
    await worktreeList(page).getByRole('option').filter({ hasText: 'task/auth-v2' }).click()
    await expect(worktreeList(page)).toHaveCount(0)
    const fileTree = page.locator('[role="tree"]')
    await expect(fileTree).toBeVisible({ timeout: 5_000 })
    await expect(fileTree.getByText('wip.txt', { exact: true })).toBeVisible({ timeout: 5_000 })

    // Switch back to the main working tree via the picker's primary row.
    await openWorktreePicker(page)
    await worktreeList(page).getByRole('option').filter({ hasText: 'primary' }).click()
    await expect(worktreeList(page)).toHaveCount(0)

    // The worktree-only file is gone; the main tree (still has src/) is back.
    await expect(fileTree.getByText('wip.txt', { exact: true })).toHaveCount(0)
    await expect(fileTree.locator('text=src')).toBeVisible({ timeout: 5_000 })
  })

  test('a non-default worktree shows a persistent indicator whose X returns to primary', async ({ page }) => {
    await selectProject(page, fixture.name)

    // PRIMARY by default → no indicator (main == primary needs no reminder).
    await expect(worktreeToggle(page)).toBeVisible({ timeout: 10_000 })
    await expect(worktreeIndicator(page)).toHaveCount(0)

    // Select auth-v2 → the persistent indicator appears (the reminder) and the explorer
    // re-roots (worktree-only wip.txt shows). The list closed on select.
    await openWorktreePicker(page)
    await worktreeList(page).getByRole('option').filter({ hasText: 'task/auth-v2' }).click()
    await expect(worktreeList(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Worktree: task/auth-v2' })).toBeVisible({ timeout: 10_000 })
    const fileTree = page.locator('[role="tree"]')
    await expect(fileTree.getByText('wip.txt', { exact: true })).toBeVisible({ timeout: 5_000 })

    // The indicator's X REMOVES the worktree → back to primary: the indicator clears and
    // the main tree (no wip.txt, has src/) returns. (Compare ref's exit-to-default.)
    await page.getByLabel('Remove worktree (return to primary)').click()
    await expect(worktreeIndicator(page)).toHaveCount(0)
    await expect(fileTree.getByText('wip.txt', { exact: true })).toHaveCount(0)
    await expect(fileTree.locator('text=src')).toBeVisible({ timeout: 5_000 })
  })
})

for (const [device, use] of Object.entries({ desktop: {}, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } })) {
  test.describe(`a new worktree on a ${device}`, () => {
    test.use(use)
    let fixture: FixtureProject
    test.beforeEach(async ({ request }) => { fixture = await createWorktreeFixture(request) })
    test.afterEach(async () => { await fixture?.dispose() })

    test('is made by its name and selected, and New Claude starts in it', async ({ page }, testInfo) => {
      const starts: unknown[] = []
      await page.route('**/api/sessions/start', async (route) => {
        starts.push(route.request().postDataJSON())
        await route.fulfill({ status: 500, json: { error: 'no agent in this test' } })
      })
      await page.goto('/')
      await selectProject(page, fixture.name)
      await page.getByLabel('Select worktree').click()
      const field = page.getByRole('textbox', { name: 'Name of the new worktree' })
      await field.fill('fix/login')
      await page.getByRole('button', { name: 'Create' }).click()
      await expect(page.getByRole('alert')).toContainText("invalid slug 'fix/login'")
      await expect(field).toHaveValue('fix/login')
      await page.getByRole('option').last().click({ trial: true }) // The list scrolls in a short pane.
      await page.screenshot({ path: testInfo.outputPath(`${device}-reason.png`) })

      await field.fill('Fix login')
      await field.press('Enter')
      await expect(page.getByRole('button', { name: 'Worktree: task/fix-login' })).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole('listbox', { name: 'Worktrees' })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`${device}-made.png`) })
      await page.getByRole('button', { name: 'New Claude in this worktree' }).click()
      await expect.poll(() => starts).toEqual([expect.objectContaining({ provider: 'claude', cwd: join(fixture.path, '.yaco/worktrees/fix-login') })])
    })
  })
}

// Worktree metadata is surfaced through the GRAPH path: open the task workspace,
// click a worktree-bearing task node, and read its detail panel. Runs against the
// isolated per-run fixture whose auth-v2 root task carries an active worktree.
test.describe('Worktree metadata via the task graph', () => {
  let fixture: FixtureProject

  test.beforeEach(async ({ request }) => {
    fixture = await createWorktreeFixture(request)
  })

  test.afterEach(async () => {
    await fixture?.dispose()
  })

  test('detail panel shows worktree label, branch, and status badge', async ({ page }) => {
    await page.goto('/')
    await selectProject(page, fixture.name)

    // Open the task workspace for the fixture project.
    await page.evaluate((name: string) => localStorage.removeItem(`yaco-task-workspace:${name}`), fixture.name)
    await page.keyboard.press('Meta+Shift+t')
    await expect(page.locator('[data-layer="nodes"] g[role="button"][aria-label^="Task:"]').first()).toBeVisible({ timeout: 15_000 })

    // Double-click the worktree-bearing task node → detail panel opens.
    await page.locator('g[role="button"][aria-label^="Task: Auth v2, status:"]').first().dblclick()
    const panel = page.getByRole('complementary', { name: 'Task details' })
    await expect(panel).toBeVisible({ timeout: 3_000 })

    // Worktree metadata: section label, worktree/branch name, and Active badge.
    await expect(panel.getByText('Worktree', { exact: true })).toBeVisible()
    await expect(panel.getByText('auth-v2', { exact: true }).first()).toBeVisible()
    await expect(panel.getByText('task/auth-v2', { exact: true })).toBeVisible()
    await expect(panel.getByText('Active', { exact: true })).toBeVisible()
  })
})
