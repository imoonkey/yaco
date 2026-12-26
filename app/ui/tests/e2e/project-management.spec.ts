import { test, expect, type Page } from './helpers/test'
import {
  waitForAppReady,
  selectProject,
  createFixtureProject,
  createBrowseFixture,
  seedSession,
  type FixtureProject,
  type BrowseFixture,
} from './helpers/workspace'

// Self-contained: every test provisions its own registered project fixture and
// a $HOME-rooted browse fixture (the /api/browse endpoint only serves paths
// under $HOME, and this machine has no fixed `~/workspace`). Enough tree files
// are seeded that the explorer scroll regression test has something to scroll.

const treeFiles = Object.fromEntries(
  Array.from({ length: 25 }, (_, i) => [`src/file_${i}.txt`, `content ${i}\n`]),
)

let fixture: FixtureProject
let browse: BrowseFixture

test.beforeEach(async ({ request }) => {
  fixture = await createFixtureProject(request, { files: treeFiles })
  browse = createBrowseFixture()
})

test.afterEach(async () => {
  await fixture.dispose()
  browse.dispose()
})

async function waitForApp(page: Page) {
  await page.goto('/')
  await waitForAppReady(page)
}

/** Get project button by name in the sidebar project list */
function projectTab(page: Page, name: string) {
  return page.locator('button', { hasText: name }).first()
}

test('offers to add a project only when it is known that there is none', async ({ page }) => {
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route('**/api/projects', async (route) => {
    await held
    await route.fulfill({ json: [] })
  })
  await page.goto('/')
  await expect(page.locator('main')).toBeAttached()
  const add = page.getByRole('button', { name: 'Add a project to get started' })
  await expect(add).toHaveCount(0)
  answer()
  await expect(add).toBeVisible()
})

test('a reload while the server is away keeps the selected project', async ({ page, request }) => {
  const second = await createFixtureProject(request)
  try {
    await waitForApp(page)
    await selectProject(page, second.name)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('yaco-ui-state'))).toContain(second.name)
    await page.route('**/api/projects', route => route.abort())
    await page.reload()
    await expect(page.getByText('Cannot load the projects')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('yaco-ui-state'))).toContain(second.name)
  } finally {
    await second.dispose()
  }
})

test('a page shows neither the project nor the notices of a test beside it', async ({ page, request }) => {
  const other = await createFixtureProject(request, { worker: 99_999_999 })
  try {
    await waitForApp(page)
    await expect(projectTab(page, fixture.name)).toBeVisible()
    expect(await (await request.get('/api/projects')).text()).toContain(other.name)
    await expect(page.getByText(other.name)).toHaveCount(0)

    const asks = (project: FixtureProject) => seedSession({
      handle: `asks-${project.name}`, sessionPath: project.path, status: 'blocked', blockReason: 'question', statusEnteredAt: new Date().toISOString(),
      spawnedBy: 'user:web', notice: 'Plain or bold?', pid: process.pid,
    })
    asks(other)
    await expect.poll(async () => (await request.get('/api/attention/feed')).text()).toContain(`asks-${other.name}`)
    asks(fixture)
    await expect(page.locator('[data-sonner-toast]').getByText(`asks-${fixture.name}`)).toBeVisible()
    await page.getByRole('button', { name: 'Notifications', exact: true }).first().click()
    await expect(page.locator('div.notif-row').filter({ hasText: `asks-${fixture.name}` })).toBeVisible()
    await expect(page.getByText(`asks-${other.name}`)).toHaveCount(0)
  } finally {
    await other.dispose()
  }
})

// --- Project Tab Context Menu ---

test.describe('Project tab context menu', () => {
  test('right-click shows context menu with Copy Path and Remove', async ({ page }) => {
    await waitForApp(page)
    await projectTab(page, fixture.name).click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu.locator('text=Copy Path')).toBeVisible()
    await expect(menu.locator('text=Remove')).toBeVisible()
  })

  test('context menu opens ABOVE the cursor (not clipped by bottom edge)', async ({ page }) => {
    await waitForApp(page)
    await projectTab(page, fixture.name).click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()

    const menuBox = await menu.boundingBox()
    const viewport = page.viewportSize()!
    expect(menuBox).toBeTruthy()
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewport.height)
  })

  test('Escape closes context menu', async ({ page }) => {
    await waitForApp(page)
    await projectTab(page, fixture.name).click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(menu).not.toBeVisible()
  })

  test('clicking outside closes context menu', async ({ page }) => {
    await waitForApp(page)
    await projectTab(page, fixture.name).click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()

    await page.locator('main').click()
    await expect(menu).not.toBeVisible()
  })
})

// --- Add Project Dialog ---

test.describe('Add Project dialog', () => {
  test('clicking + opens modal dialog (not window.prompt)', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const dialog = page.locator('text=Add Project').first()
    await expect(dialog).toBeVisible()

    const pathInput = page.locator('input[type="text"]')
    await expect(pathInput).toBeVisible()
    await expect(pathInput).toBeFocused()

    await expect(page.locator('button', { hasText: 'Cancel' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible()
  })

  test('typing path triggers directory autocomplete', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const pathInput = page.locator('input[type="text"]')
    await pathInput.fill(browse.root + '/')

    // Autocomplete fires a /api/browse fetch; wait for an entry, not a sleep.
    const entries = page.locator('.cursor-pointer', { hasText: /\w+/ })
    await expect(entries.first()).toBeVisible({ timeout: 10_000 })
    expect(await entries.count()).toBeGreaterThan(0)
  })

  test('git repos show green indicator', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const pathInput = page.locator('input[type="text"]')
    await pathInput.fill(browse.root + '/')

    // The fixture's `with-git` subdir is a git repo → shows the "git" label.
    await expect(page.locator('text=git').first()).toBeVisible({ timeout: 10_000 })
  })

  test('clicking suggestion drills into subdirectory', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const pathInput = page.locator('input[type="text"]')
    await pathInput.fill(browse.root + '/')

    const dropdown = page.locator('.rounded-md.overflow-y-auto')
    await expect(dropdown).toBeVisible({ timeout: 10_000 })
    const firstEntry = dropdown.locator('.cursor-pointer').first()
    const entryName = await firstEntry.locator('.truncate').textContent()
    await firstEntry.click()

    const newValue = await pathInput.inputValue()
    expect(newValue).toContain(entryName!)
    expect(newValue).toMatch(/\/$/)
  })

  test('Escape closes the dialog', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const dialogInput = page.locator('input[type="text"]')
    await expect(dialogInput).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialogInput).not.toBeVisible()
  })

  test('Cancel button closes the dialog', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const dialogInput = page.locator('input[type="text"]')
    await expect(dialogInput).toBeVisible()
    await page.locator('button', { hasText: 'Cancel' }).click()
    await expect(dialogInput).not.toBeVisible()
  })

  test('adding duplicate project shows inline error', async ({ page }) => {
    await waitForApp(page)
    await page.locator('button[aria-label="Add project"]').click()

    const pathInput = page.locator('input[type="text"]')
    await pathInput.fill(fixture.path)

    await page.getByRole('button', { name: 'Add', exact: true }).click()

    // Should show inline error, NOT an alert.
    await expect(page.locator('text=already registered')).toBeVisible({ timeout: 3000 })
  })
})

// --- Browse API ---

test.describe('Browse API', () => {
  test('returns directory entries with isGit', async ({ page }) => {
    await page.goto('/')
    const prefix = browse.root + '/'
    const result = await page.evaluate(async (prefix) => {
      const res = await fetch('/api/browse?prefix=' + encodeURIComponent(prefix))
      return res.json() as Promise<{ entries: { name: string; path: string; isGit: boolean }[] }>
    }, prefix)

    expect(result.entries.length).toBeGreaterThan(0)
    for (const entry of result.entries) {
      expect(entry).toHaveProperty('name')
      expect(entry).toHaveProperty('path')
      expect(entry).toHaveProperty('isGit')
      expect(typeof entry.isGit).toBe('boolean')
    }
    // The git subdir is flagged, the plain one is not.
    expect(result.entries.find((e) => e.name === browse.gitDir)?.isGit).toBe(true)
    expect(result.entries.find((e) => e.name === browse.plainDir)?.isGit).toBe(false)
  })

  test('rejects paths outside $HOME', async ({ page }) => {
    await page.goto('/')
    const status = await page.evaluate(async () => {
      const res = await fetch('/api/browse?prefix=' + encodeURIComponent('/etc/'))
      return res.status
    })
    expect(status).toBe(400)
  })

  test('returns empty entries for nonexistent path', async ({ page }) => {
    await page.goto('/')
    const result = await page.evaluate(async () => {
      const res = await fetch('/api/browse?prefix=' + encodeURIComponent('~/nonexistent_path_xyz_123/'))
      return res.json() as Promise<{ entries: { name: string }[] }>
    })
    expect(result.entries).toEqual([])
  })
})

// --- Workspace Sidebar Regressions ---

test.describe('Workspace sidebar', () => {
  test('explorer/changes resize handle is visible and draggable', async ({ page }) => {
    await waitForApp(page)
    await selectProject(page, fixture.name)

    await expect(page.locator(`[aria-label="${fixture.name} section"]`)).toBeVisible({ timeout: 5000 })
    await expect(page.locator('text=Changes').first()).toBeVisible({ timeout: 5000 })

    const handle = page.locator('.resize-handle-h').first()
    await expect(handle).toBeVisible()

    const handleBoxBefore = await handle.boundingBox()
    expect(handleBoxBefore).toBeTruthy()

    await page.mouse.move(handleBoxBefore!.x + handleBoxBefore!.width / 2, handleBoxBefore!.y)
    await page.mouse.down()
    await page.mouse.move(handleBoxBefore!.x + handleBoxBefore!.width / 2, handleBoxBefore!.y + 50, { steps: 10 })
    await page.mouse.up()

    const handleBoxAfter = await handle.boundingBox()
    expect(handleBoxAfter).toBeTruthy()
    expect(handleBoxAfter!.y).toBeGreaterThan(handleBoxBefore!.y)
  })

  test('explorer scroll position is preserved during interaction', async ({ page }) => {
    await waitForApp(page)
    await selectProject(page, fixture.name)

    await page.getByRole('treeitem', { name: 'src', exact: true }).click()
    await expect(page.getByRole('treeitem', { name: 'file_0.txt' })).toBeVisible()
    const scrollable = page.getByRole('tree').locator('[style*="overflow: auto"]')
    await scrollable.evaluate((el) => { el.scrollTop = 200 })
    await expect.poll(() => scrollable.evaluate((el) => el.scrollTop)).toBe(200)

    // Playwright scrolls by itself to a row that is hidden, or that takes no click: the
    // list takes none for 150 ms after a scroll.
    await page.waitForTimeout(400)
    await page.getByText('file_20.txt', { exact: true }).click()
    await expect(page.locator('[data-testid="group-tab"][data-tab-kind="editor"]')).toHaveCount(1)
    await page.waitForTimeout(1500) // A late render must not set it back.
    expect(await scrollable.evaluate((el) => el.scrollTop)).toBe(200)
  })
})
