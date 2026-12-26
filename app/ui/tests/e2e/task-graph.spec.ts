import { test, expect, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createFixtureProject, openFileViaSearch, seedSession, selectProject, type FixtureProject } from './helpers/workspace'

// V1 task workspace: a single stacked graph workspace. No Board/List/Archive
// panels, no milestone columns, no horizontal pan/zoom canvas — roots stack
// vertically, workset is a filter, and only real `depends` edges render.

type Project = { name: string; path: string }

// A self-contained task graph exercising every shape these specs probe: ≥2
// active roots that stack, a group with children + real depends edges, a
// backlog group, an archive root (hidden by default), a leaf WITH an estimate
// and several WITHOUT (assumed-hatch), and enough visible rows to overflow a
// short viewport vertically.
const t = (
  parent: string | null,
  workset: string,
  title: string,
  extra: Record<string, unknown> = {},
) => ({
  parent,
  depends: [] as string[],
  state: workset === 'archive' ? 'done' : 'ready',
  workset,
  title,
  description: title.toLowerCase(),
  acceptCriteria: ['ships'],
  worktree: null,
  ...extra,
})

const TASK_GRAPH: Record<string, ReturnType<typeof t>> = {
  'alpha-root': t(null, 'active', 'Alpha Root'),
  'alpha-design': t('alpha-root', 'active', 'Alpha Design'),
  'alpha-build': t('alpha-root', 'active', 'Alpha Build', { depends: ['alpha-design'], estimate: '2d' }),
  'alpha-verify': t('alpha-root', 'active', 'Alpha Verify', { depends: ['alpha-build'] }),
  'beta-root': t(null, 'active', 'Beta Root'),
  'beta-impl': t('beta-root', 'active', 'Beta Impl'),
  'beta-docs': t('beta-root', 'active', 'Beta Docs', { depends: ['beta-impl'] }),
  'epsilon-root': t(null, 'active', 'Epsilon Root'),
  'zeta-task': t(null, 'active', 'Zeta Task'),
  'eta-task': t(null, 'active', 'Eta Task'),
  'gamma-backlog': t(null, 'backlog', 'Gamma Backlog'),
  'gamma-research': t('gamma-backlog', 'backlog', 'Gamma Research'),
  'theta-backlog': t(null, 'backlog', 'Theta Backlog'),
  'delta-archived': t(null, 'archive', 'Delta Archived'),
  'delta-cleanup': t('delta-archived', 'archive', 'Delta Cleanup'),
  'iota-archived': t(null, 'archive', 'Iota Archived'),
}

let fixture: FixtureProject

test.beforeEach(async ({ request }) => {
  fixture = await createFixtureProject(request, { tasks: TASK_GRAPH })
})

test.afterEach(async () => {
  await fixture.dispose()
})

/** Open the single Tasks workspace (overlay) for the provisioned fixture. */
async function openTaskGraph(page: Page): Promise<Project> {
  await page.goto('/')
  await page.locator('button', { hasText: fixture.name }).first().click()
  // Start from default workspace state (active+backlog, nothing collapsed).
  await page.evaluate((name: string) => localStorage.removeItem(`yaco-task-workspace:${name}`), fixture.name)

  await page.keyboard.press('Meta+Shift+t')
  await expect(page.locator('[data-layer="nodes"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-layer="nodes"] g[role="button"][aria-label^="Task:"]').first()).toBeVisible({ timeout: 15_000 })
  return fixture
}

const taskNodes = (page: Page) => page.locator('[data-layer="nodes"] g[role="button"][aria-label^="Task:"]')

const nodeByTitle = (page: Page, title: string) =>
  page.locator(`g[role="button"][aria-label^="Task: ${title}, status:"]`)

const cssString = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
const nodeById = (page: Page, id: string) =>
  page.locator(`[data-layer="nodes"] g[role="button"][data-task-id="${cssString(id)}"]`)

/**
 * Discover a root task in each of the active + archive worksets, with a unique,
 * selector-safe title, so the test can assert node presence/absence by title.
 */
async function discoverWorksetRoots(page: Page, project: string) {
  return page.evaluate(async (name: string) => {
    const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
    const { tasks } = await res.json() as {
      tasks: Record<string, { title: string; parent: string | null; workset?: string }>
    }
    const entries = Object.values(tasks)
    const titleCount = new Map<string, number>()
    for (const t of entries) titleCount.set(t.title, (titleCount.get(t.title) ?? 0) + 1)
    const safe = (t: { title: string }) => !/["\\]/.test(t.title) && titleCount.get(t.title) === 1
    const pick = (ws: string) => entries.find(t =>
      (t.workset ?? 'active') === ws && t.parent === null && safe(t))
    const archive = pick('archive')
    const active = pick('active')
    return { archiveTitle: archive?.title ?? null, activeTitle: active?.title ?? null }
  }, project)
}

/** Pick a default-visible group whose chevron can hide/show at least one row. */
async function discoverVisibleGroup(page: Page, project: string) {
  return page.evaluate(async (name: string) => {
    type Task = { parent: string | null; workset?: string }
    const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
    const { tasks } = await res.json() as { tasks: Record<string, Task> }
    const childrenByTask = new Map<string, string[]>()
    for (const [id, task] of Object.entries(tasks)) {
      if (!task.parent) continue
      childrenByTask.set(task.parent, [...(childrenByTask.get(task.parent) ?? []), id])
    }
    const defaultWorksets = new Set(['active', 'backlog'])
    const isDefaultVisible = (id: string) => {
      let current: string | null = id
      const visited = new Set<string>()
      while (current && !visited.has(current)) {
        visited.add(current)
        const task = tasks[current]
        if (!task || !defaultWorksets.has(task.workset ?? 'active')) return false
        current = task.parent
      }
      return true
    }
    return Object.keys(tasks).find(id =>
      isDefaultVisible(id) && (childrenByTask.get(id) ?? []).some(isDefaultVisible)
    ) ?? null
  }, project)
}

/** Background-rect geometry for every visible task node. */
async function nodeRects(page: Page) {
  return page.locator('[data-layer="nodes"] g[role="button"][aria-label^="Task:"] > rect:nth-of-type(1)')
    .evaluateAll(els => els.map(el => ({
      x: parseFloat(el.getAttribute('x') || '0'),
      y: parseFloat(el.getAttribute('y') || '0'),
      width: parseFloat(el.getAttribute('width') || '0'),
    })))
}

// --- Pseudo-Gantt helpers ----------------------------------------------------

const layoutModeGroup = (page: Page) => page.locator('[role="group"][aria-label="Layout mode"]')
const ganttBars = (page: Page) => page.locator('[data-layer="bars"] g[data-task-id]')
// The single scroll container owned by TaskGraphScreen (vertical scroll + the
// Gantt's one approved horizontal carve-out).
const ganttScroll = (page: Page) => page.locator('.overflow-y-scroll.overflow-x-auto').first()

/** Switch the workspace into Pseudo-Gantt mode and wait for bars to render. */
async function switchToGantt(page: Page) {
  await layoutModeGroup(page).getByRole('button', { name: 'Gantt' }).click()
  await expect(page.locator('[data-layer="bars"]')).toBeVisible({ timeout: 10_000 })
  await expect(ganttBars(page).first()).toBeVisible({ timeout: 10_000 })
}

/** Re-open the task workspace for `project` after a fresh navigation WITHOUT
 *  clearing persisted workspace state, so layout/workset/collapse restore. The
 *  tasks view normally auto-restores from the persisted layout; only toggle it
 *  open if it did not come back on its own. */
async function reopenWorkspace(page: Page, project: Project) {
  await page.goto('/')
  await page.locator('button', { hasText: project.name }).first().click()
  const nodes = page.locator('[data-layer="nodes"] g[role="button"][aria-label^="Task:"]').first()
  const restored = await nodes.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true).catch(() => false)
  if (!restored) await page.keyboard.press('Meta+Shift+t')
  await expect(nodes).toBeVisible({ timeout: 15_000 })
}

/** Drag the Gantt divider right by `dx` px to widen the frozen left column
 *  (used to force horizontal overflow without a zoom control). */
async function widenLeftColumn(page: Page, dx: number) {
  const divider = page.locator('[data-testid="gantt-divider"]')
  const box = (await divider.boundingBox())!
  const cy = box.y + 200
  await page.mouse.move(box.x + box.width / 2, cy)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, cy, { steps: 6 })
  await page.mouse.up()
}

test.describe('Task workspace (Pseudo-Gantt mode)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('layout switch toggles Stacked↔Gantt, persists across reload, and a stale layout falls back to Stacked', async ({ page }) => {
    const project = await openTaskGraph(page)
    const group = layoutModeGroup(page)

    // Default: Stacked selected, no Gantt bars in the DOM.
    await expect(group.getByRole('button', { name: 'Stacked' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-layer="bars"]')).toHaveCount(0)

    // Switch to Gantt → bars render and Gantt is pressed.
    await switchToGantt(page)
    await expect(group.getByRole('button', { name: 'Gantt' })).toHaveAttribute('aria-pressed', 'true')
    expect(await ganttBars(page).count()).toBeGreaterThan(0)

    // Switch back to Stacked → bars gone, stacked rows present.
    await group.getByRole('button', { name: 'Stacked' }).click()
    await expect(page.locator('[data-layer="bars"]')).toHaveCount(0)
    await expect(taskNodes(page).first()).toBeVisible()

    // Persistence: re-enter Gantt, re-open the workspace from a fresh load → still Gantt.
    await switchToGantt(page)
    await reopenWorkspace(page, project)
    await expect(layoutModeGroup(page).getByRole('button', { name: 'Gantt' })).toHaveAttribute('aria-pressed', 'true')
    await expect(ganttBars(page).first()).toBeVisible({ timeout: 10_000 })

    // A stale/unknown persisted layout value resolves back to Stacked.
    await page.evaluate((name: string) => {
      const key = `yaco-task-workspace:${name}`
      const cur = JSON.parse(localStorage.getItem(key) || '{}')
      localStorage.setItem(key, JSON.stringify({ ...cur, layout: 'timeline-x9' }))
    }, project.name)
    await reopenWorkspace(page, project)
    await expect(layoutModeGroup(page).getByRole('button', { name: 'Stacked' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-layer="bars"]')).toHaveCount(0)
  })

  test('the frozen left task column does not move during horizontal scroll', async ({ page }) => {
    await openTaskGraph(page)
    await switchToGantt(page)
    await widenLeftColumn(page, 700) // push total width past the viewport → horizontal overflow

    const scroller = ganttScroll(page)
    await expect.poll(() => scroller.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)

    const node = taskNodes(page).first()
    const bar = ganttBars(page).first()
    const nodeBefore = await node.boundingBox()
    const barBefore = await bar.boundingBox()
    expect(nodeBefore).toBeTruthy()
    expect(barBefore).toBeTruthy()

    await scroller.evaluate(el => { el.scrollLeft = Math.floor((el.scrollWidth - el.clientWidth) / 2) })
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)

    const nodeAfter = await node.boundingBox()
    const barAfter = await bar.boundingBox()
    // Sticky-left column: the left-pane node's viewport x must not move with the scroll.
    expect(Math.abs(nodeAfter!.x - nodeBefore!.x)).toBeLessThan(1.5)
    // The time pane DID scroll — a bar moved left by (roughly) the scroll amount.
    expect(barAfter!.x).toBeLessThan(barBefore!.x - 50)
  })

  test('the frozen ruler does not move during vertical scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 }) // short viewport → vertical overflow
    await openTaskGraph(page)
    await switchToGantt(page)

    const scroller = ganttScroll(page)
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)

    const ruler = page.locator('[data-testid="gantt-ruler"]')
    await expect(ruler).toBeVisible()
    const rulerBefore = await ruler.boundingBox()
    const barBefore = await ganttBars(page).first().boundingBox()

    await scroller.evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2) })
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0)

    const rulerAfter = await ruler.boundingBox()
    const barAfter = await ganttBars(page).first().boundingBox()
    // Sticky-top ruler: its viewport y must not move with the vertical scroll.
    expect(Math.abs(rulerAfter!.y - rulerBefore!.y)).toBeLessThan(1.5)
    // The content DID scroll under it — a bar moved up.
    expect(barAfter!.y).toBeLessThan(barBefore!.y - 50)
  })

  test('a task with a missing estimate renders the assumed-estimate hatch', async ({ page }) => {
    const project = await openTaskGraph(page)
    // A default-visible leaf (non-archive, no archived ancestor) with no estimate.
    const id = await page.evaluate(async (name: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
      const { tasks } = await res.json() as {
        tasks: Record<string, { parent: string | null; workset?: string; estimate?: string | null }>
      }
      const childOf = new Set<string>()
      for (const t of Object.values(tasks)) if (t.parent) childOf.add(t.parent)
      const ws = (tid: string) => tasks[tid]?.workset ?? 'active'
      const archived = (tid: string) => {
        let cur: string | null = tid
        const seen = new Set<string>()
        while (cur && !seen.has(cur)) { seen.add(cur); if (ws(cur) === 'archive') return true; cur = tasks[cur]?.parent ?? null }
        return false
      }
      for (const [tid, t] of Object.entries(tasks)) {
        if (!childOf.has(tid) && !archived(tid) && !t.estimate) return tid
      }
      return null
    }, project.name)
    expect(id, 'a default-visible leaf with a missing estimate').toBeTruthy()

    await switchToGantt(page)
    const bar = page.locator(`[data-layer="bars"] g[data-task-id="${id}"]`)
    await expect(bar).toHaveCount(1)
    await expect(bar).toHaveAttribute('data-assumed', 'true')
    // The assumed flag is backed by the diagonal hatch overlay rect.
    await expect(bar.locator('rect[fill="url(#gantt-assumed-hatch)"]')).toHaveCount(1)
  })

  test('renders only real depends edges — never CPM effective-predecessor edges', async ({ page }) => {
    const project = await openTaskGraph(page)
    // Distinct real-`depends` anchor pairs among the default-visible tasks.
    const expectedPairs = await page.evaluate(async (name: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
      const { tasks } = await res.json() as { tasks: Record<string, { depends?: string[]; workset?: string }> }
      const visible = new Set(Object.entries(tasks)
        .filter(([, t]) => (t.workset ?? 'active') !== 'archive')
        .map(([id]) => id))
      const pairs = new Set<string>()
      for (const id of visible) {
        for (const dep of tasks[id].depends ?? []) {
          if (visible.has(dep) && dep !== id) pairs.add(`${dep}->${id}`)
        }
      }
      return pairs.size
    }, project.name)
    expect(expectedPairs).toBeGreaterThan(0)

    await switchToGantt(page)
    const edgeCount = await page.locator('[data-layer="edges"] > g > path').count()
    // Gantt draws ONLY real `depends` (finish-to-start), resolved to visible anchors
    // and minus right-to-left back-edges. Leaking the CPM effective-predecessor graph
    // (group deps expanded to per-leaf edges) would inflate the count well past the
    // real-depends pairs — assert it is non-empty and never exceeds them.
    expect(edgeCount).toBeGreaterThan(0)
    expect(edgeCount).toBeLessThanOrEqual(expectedPairs)
  })

  test('workset filter drops and restores rows in Gantt mode', async ({ page }) => {
    await openTaskGraph(page)
    await switchToGantt(page)
    const before = await taskNodes(page).count()
    const barsBefore = await ganttBars(page).count()
    expect(before).toBeGreaterThan(0)

    await page.locator('button[aria-label="Workset: active"]').click()
    await expect(page.locator('button[aria-label="Workset: active"]')).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => taskNodes(page).count()).toBeLessThan(before)
    await expect.poll(() => ganttBars(page).count()).toBeLessThanOrEqual(barsBefore)

    await page.locator('button[aria-label="Workset: active"]').click()
    await expect.poll(() => taskNodes(page).count()).toBe(before)
  })

  test('collapse/expand all responds in Gantt mode', async ({ page }) => {
    await openTaskGraph(page)
    await switchToGantt(page)
    const expanded = await taskNodes(page).count()

    await page.getByRole('button', { name: 'Collapse all groups' }).click()
    await expect.poll(() => taskNodes(page).count()).toBeLessThan(expanded)

    await page.getByRole('button', { name: 'Expand all groups' }).click()
    await expect.poll(() => taskNodes(page).count()).toBe(expanded)
  })

  test('selecting a leaf bar highlights its row in Gantt mode', async ({ page }) => {
    await openTaskGraph(page)
    await switchToGantt(page)

    const leafBar = page.locator('[data-layer="bars"] g[data-task-id][data-summary="false"]').first()
    const id = await leafBar.getAttribute('data-task-id')
    expect(id).toBeTruthy()
    const node = page.locator(`[data-layer="nodes"] g[data-task-id="${id}"]`)

    await expect(node).toHaveAttribute('data-selected', 'false')
    await leafBar.click()
    await expect(node).toHaveAttribute('data-selected', 'true')
  })

  test('search highlights matches and Enter selects in Gantt mode', async ({ page }) => {
    const project = await openTaskGraph(page)
    await switchToGantt(page)

    const search = page.locator('input[placeholder="Search tasks..."]')
    await expect(search).toBeVisible()
    const term = await page.evaluate(async (name: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
      const { tasks } = await res.json() as { tasks: Record<string, unknown> }
      const id = Object.keys(tasks)[0] ?? ''
      return id.split('-')[0] || id
    }, project.name)
    expect(term.length).toBeGreaterThan(0)

    await search.fill(term)
    await expect(page.locator('span', { hasText: /[1-9]\d* match/ })).toBeVisible({ timeout: 3_000 })

    await search.press('Enter')
    await expect(page.locator('[data-layer="nodes"] g[data-selected="true"]')).toHaveCount(1, { timeout: 3_000 })
    await expect(page.getByRole('complementary', { name: 'Task details' })).toHaveCount(0)
  })

  test('the left column renders the same workset section dividers as stacked', async ({ page }) => {
    await openTaskGraph(page)
    // Show every workset so non-active section dividers (Backlog/Archive) exist.
    await page.locator('button[aria-label="Workset: archive"]').click()

    const sections = page.locator('[data-layer="sections"] text')
    await expect.poll(() => sections.count()).toBeGreaterThan(0) // stacked draws dividers
    const stackedLabels = await sections.allTextContents()

    // Gantt reuses the same TaskGraphRows path → identical section dividers.
    await switchToGantt(page)
    await expect.poll(() => sections.count()).toBe(stackedLabels.length)
    expect(await sections.allTextContents()).toEqual(stackedLabels)
  })

  test('the divider resizes the left column and the width persists', async ({ page }) => {
    const project = await openTaskGraph(page)
    await switchToGantt(page)

    const divider = page.locator('[data-testid="gantt-divider"]')
    await expect(divider).toBeVisible()
    const leftCol = page.locator('[data-layer="nodes"]').first().locator('xpath=ancestor::*[name()="svg"][1]')
    const startWidth = (await leftCol.boundingBox())!.width

    // Drag the divider handle right by ~160px → the left column widens by ~that much.
    const box = (await divider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 200, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + 200, { steps: 4 })
    await page.mouse.up()

    await expect.poll(async () => (await leftCol.boundingBox())!.width).toBeGreaterThan(startWidth + 40)
    const widened = (await leftCol.boundingBox())!.width

    // The override persists and is re-applied on a fresh load.
    const persisted = await page.evaluate((name: string) =>
      JSON.parse(localStorage.getItem(`yaco-task-workspace:${name}`) || '{}').ganttLeftWidth, project.name)
    expect(persisted).toBeGreaterThan(startWidth + 40)

    await reopenWorkspace(page, project)
    await switchToGantt(page)
    const restoredLeftCol = page.locator('[data-layer="nodes"]').first().locator('xpath=ancestor::*[name()="svg"][1]')
    await expect.poll(async () => (await restoredLeftCol.boundingBox())!.width).toBeGreaterThan(widened - 5)
  })
})

test.describe('Task workspace (V1 stacked graph)', () => {
  test('renders task nodes — no milestone columns, no Board/List/Archive surfaces', async ({ page }) => {
    await openTaskGraph(page)

    // Task nodes render.
    expect(await taskNodes(page).count()).toBeGreaterThan(0)

    // The retired milestone-column layer is gone.
    expect(await page.locator('[data-layer="milestones"]').count()).toBe(0)

    // No Board/List/Archive surface switchers anywhere in the workspace.
    for (const surface of ['Board', 'List', 'Archive']) {
      expect(await page.getByRole('button', { name: surface, exact: true }).count()).toBe(0)
      expect(await page.getByRole('tab', { name: surface, exact: true }).count()).toBe(0)
    }

    // Layout is Stacked (selected); Pseudo-Gantt is the enabled second mode (desktop).
    const layout = page.locator('[role="group"][aria-label="Layout mode"]')
    await expect(layout.getByRole('button', { name: 'Stacked' })).toHaveAttribute('aria-pressed', 'true')
    await expect(layout.getByRole('button', { name: 'Gantt' })).toBeEnabled()
  })

  test('root sections stack vertically and share one left edge (full-width rows)', async ({ page }) => {
    await openTaskGraph(page)
    const rects = await nodeRects(page)
    expect(rects.length).toBeGreaterThan(1)

    const xs = rects.map(r => r.x)
    const ys = rects.map(r => r.y)
    const minX = Math.min(...xs)

    // Multiple top-level rows share the leftmost edge (a vertical stack, not a
    // side-by-side root lane layout).
    const atLeftEdge = rects.filter(r => Math.abs(r.x - minX) < 0.5)
    expect(atLeftEdge.length).toBeGreaterThan(1)
    // Those left-edge rows sit at distinct, increasing y values.
    const leftYs = [...new Set(atLeftEdge.map(r => r.y))].sort((a, b) => a - b)
    expect(leftYs.length).toBe(atLeftEdge.length)

    // The layout is far taller than it is wide (vertical scroll, not horizontal).
    const ySpan = Math.max(...ys) - Math.min(...ys)
    const xSpan = Math.max(...xs) - minX
    expect(ySpan).toBeGreaterThan(xSpan)

    // Rows share a right edge, so every left-edge (root) row has the same width,
    // at least the minimum card-width floor (280). Exact width-fill is proven
    // precisely in the taskGraphModel unit test.
    const leftWidths = new Set(atLeftEdge.map(r => Math.round(r.width)))
    expect(leftWidths.size).toBe(1)
    expect(atLeftEdge[0].width).toBeGreaterThanOrEqual(280)
  })

  test('only real dependency edges render (count matches the depends graph)', async ({ page }) => {
    const project = await openTaskGraph(page)

    // Expected: distinct dependency anchor-pairs among the visible (default
    // active+backlog, all expanded) tasks — nothing structural.
    const expectedEdgePairs = await page.evaluate(async (name: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
      const { tasks } = await res.json() as { tasks: Record<string, { depends?: string[]; workset?: string }> }
      const visible = new Set(Object.entries(tasks)
        .filter(([, t]) => (t.workset ?? 'active') !== 'archive')
        .map(([id]) => id))
      const pairs = new Set<string>()
      for (const id of visible) {
        for (const dep of tasks[id].depends ?? []) {
          if (visible.has(dep) && dep !== id) pairs.add(`${dep}->${id}`)
        }
      }
      return pairs.size
    }, project.name)

    const edgePaths = page.locator('[data-layer="edges"] > g > path')
    expect(expectedEdgePairs).toBeGreaterThan(0)
    expect(await edgePaths.count()).toBe(expectedEdgePairs)
  })

  test('node click selects first, then toggles the detail panel for the selected task', async ({ page }) => {
    await openTaskGraph(page)

    // Pick the node with the longest title to exercise full-title access.
    const labels = await taskNodes(page).evaluateAll(els =>
      els.map(el => el.getAttribute('aria-label') || ''))
    const longest = labels
      .map(l => l.match(/^Task: (.+), status:/)?.[1] ?? '')
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)[0]
    expect(longest.length).toBeGreaterThan(0)

    // The node carries the full, untruncated title in its accessible name.
    const node = page.locator(`g[role="button"][aria-label^="Task: ${longest}, status:"]`).first()
    const panel = page.getByRole('complementary', { name: 'Task details' })
    const clickVisibleNodeEdge = () => node.click({ position: { x: 24, y: 18 } })

    await clickVisibleNodeEdge()
    await expect(node).toHaveAttribute('data-selected', 'true')
    await expect(panel).toHaveCount(0)

    await clickVisibleNodeEdge()
    await expect(panel).toBeVisible({ timeout: 3_000 })
    await expect(panel.getByText(longest, { exact: true }).first()).toBeVisible()

    await clickVisibleNodeEdge()
    await expect(panel).toHaveCount(0)
    await expect(node).toHaveAttribute('data-selected', 'true')

    await clickVisibleNodeEdge()
    await expect(panel).toBeVisible({ timeout: 3_000 })

    await panel.getByRole('button', { name: 'Close task details' }).click()
    await expect(panel).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(node).toHaveAttribute('data-selected', 'false')

    await node.dblclick({ position: { x: 24, y: 18 } })
    await expect(panel).toBeVisible({ timeout: 3_000 })
  })

  test('group chevron toggles collapse without selecting or opening task details', async ({ page }) => {
    const project = await openTaskGraph(page)
    const groupId = await discoverVisibleGroup(page, project.name)
    expect(groupId, 'default-visible group task with visible children').toBeTruthy()

    const node = nodeById(page, groupId!)
    const panel = page.getByRole('complementary', { name: 'Task details' })
    const expandedCount = await taskNodes(page).count()

    await expect(node).toHaveAttribute('data-selected', 'false')
    await node.click({ position: { x: 8, y: 18 } })
    await expect.poll(() => taskNodes(page).count()).toBeLessThan(expandedCount)
    await expect(node).toHaveAttribute('data-selected', 'false')
    await expect(panel).toHaveCount(0)

    await node.click({ position: { x: 8, y: 18 } })
    await expect.poll(() => taskNodes(page).count()).toBe(expandedCount)
    await expect(node).toHaveAttribute('data-selected', 'false')
    await expect(panel).toHaveCount(0)

    await node.dblclick({ position: { x: 8, y: 18 } })
    await expect.poll(() => taskNodes(page).count()).toBe(expandedCount)
    await expect(node).toHaveAttribute('data-selected', 'false')
    await expect(panel).toHaveCount(0)
  })

  test('detail panel overlays the graph and resizes from its left border', async ({ page }) => {
    await openTaskGraph(page)

    // The graph's own <svg> — the one wrapping the node layer. `svg.first()` in
    // document order is chrome iconography (the usage-quota rail's `lg:hidden`
    // provider icon renders first and has no box at this viewport).
    const svg = page.locator('[data-layer="nodes"]').first().locator('xpath=ancestor::*[name()="svg"][1]')
    const node = taskNodes(page).first()
    const beforeSvg = await svg.boundingBox()
    expect(beforeSvg).toBeTruthy()

    await node.dblclick()
    const panel = page.getByRole('complementary', { name: 'Task details' })
    await expect(panel).toBeVisible({ timeout: 3_000 })
    // The panel slides in: before the end, its border is not where the pointer will press.
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))

    const openSvg = await svg.boundingBox()
    expect(openSvg).toBeTruthy()
    expect(Math.abs(openSvg!.width - beforeSvg!.width)).toBeLessThan(8)

    const beforePanel = await panel.boundingBox()
    const handle = page.getByRole('separator', { name: 'Resize task details' })
    const handleBox = await handle.boundingBox()
    expect(beforePanel).toBeTruthy()
    expect(handleBox).toBeTruthy()

    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(handleBox!.x - 120, handleBox!.y + handleBox!.height / 2, { steps: 6 })
    await page.mouse.up()

    const afterPanel = await panel.boundingBox()
    const resizedSvg = await svg.boundingBox()
    expect(afterPanel).toBeTruthy()
    expect(resizedSvg).toBeTruthy()
    expect(afterPanel!.width).toBeGreaterThan(beforePanel!.width + 80)
    expect(Math.abs(resizedSvg!.width - beforeSvg!.width)).toBeLessThan(8)
  })

  test('the search stays in reach beside the open detail panel, and goes to the archive', async ({ page }) => {
    await openTaskGraph(page)
    await nodeById(page, 'zeta-task').dblclick()
    const panel = page.getByRole('complementary', { name: 'Task details' })
    await expect(panel).toBeVisible()

    const search = page.locator('input[placeholder="Search tasks..."]')
    await search.click()
    await search.fill('Delta Cleanup')
    await search.press('Enter')
    await expect(nodeById(page, 'delta-cleanup')).toHaveAttribute('data-selected', 'true')
    await expect(nodeById(page, 'delta-cleanup')).toBeInViewport()
    await expect(panel).toContainText('Delta Cleanup')
  })

  test('an open state menu keeps its keys: the task that the user sees is the one that changes', async ({ page }) => {
    await openTaskGraph(page)
    await nodeById(page, 'zeta-task').dblclick()
    const panel = page.getByRole('complementary', { name: 'Task details' })
    await panel.getByText('Ready', { exact: true }).click()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.locator('g[aria-label="Task: Zeta Task, status: running"]')).toBeVisible({ timeout: 10_000 })
    await expect(panel).toContainText('Zeta Task')
  })

  test('new tasks above the view do not move it, and the tab comes back at the same place', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 })
    await openTaskGraph(page)
    const scroller = ganttScroll(page)
    await nodeById(page, 'gamma-research').dblclick()
    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const y = async () => (await nodeById(page, 'gamma-research').boundingBox())!.y
    const before = await y()
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop)

    const added = Object.fromEntries([1, 2, 3].map(i => [`alpha-new-${i}`, t('alpha-root', 'active', `Alpha New ${i}`)]))
    writeFileSync(join(fixture.path, '.yaco/plan/tasks/tasks.json'), JSON.stringify({ ...TASK_GRAPH, ...added }))
    await expect(nodeById(page, 'alpha-new-3')).toBeAttached({ timeout: 10_000 })
    expect(Math.abs(await y() - before)).toBeLessThan(2)
    const scroll = await scroller.evaluate((el) => el.scrollTop)
    expect(scroll).toBeGreaterThan(scrollBefore)

    await openFileViaSearch(page, 'README.md')
    await expect(taskNodes(page)).toHaveCount(0)
    await page.locator('[data-testid="group-tab"][data-tab-kind="tasks"]').click()
    await expect(page.getByRole('complementary', { name: 'Task details' })).toContainText('Gamma Research')
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scroll)
  })

  test('search highlights matches and Enter selects without opening the detail panel', async ({ page }) => {
    const project = await openTaskGraph(page)

    const search = page.locator('input[placeholder="Search tasks..."]')
    await expect(search).toBeVisible()

    // Derive a term guaranteed to match: the leading segment of a real task id
    // (searchTasks matches substrings of title or id).
    const term = await page.evaluate(async (name: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(name)}`)
      const { tasks } = await res.json() as { tasks: Record<string, unknown> }
      const id = Object.keys(tasks)[0] ?? ''
      return id.split('-')[0] || id
    }, project.name)
    expect(term.length).toBeGreaterThan(0)

    await search.fill(term)
    const matches = page.locator('span', { hasText: /[1-9]\d* match/ })
    await expect(matches).toBeVisible({ timeout: 3_000 })

    await search.press('Enter')
    await expect(page.locator('[data-layer="nodes"] g[data-selected="true"]')).toHaveCount(1, { timeout: 3_000 })
    await expect(page.getByRole('complementary', { name: 'Task details' })).toHaveCount(0)
  })

  test('workset filter: defaults to active+backlog with archive off, and filters the graph', async ({ page }) => {
    await openTaskGraph(page)

    const worksetGroup = page.locator('[role="group"][aria-label="Workset filter"]')
    await expect(worksetGroup).toBeVisible()

    // Default workset state: active + backlog enabled, archive hidden.
    await expect(page.locator('button[aria-label="Workset: active"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('button[aria-label="Workset: backlog"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('button[aria-label="Workset: archive"]')).toHaveAttribute('aria-pressed', 'false')

    // Workset is a real filter: disabling the active workset drops active nodes.
    const before = await taskNodes(page).count()
    expect(before).toBeGreaterThan(0)
    await page.locator('button[aria-label="Workset: active"]').click()
    await expect(page.locator('button[aria-label="Workset: active"]')).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => taskNodes(page).count()).toBeLessThan(before)

    // Re-enabling restores them.
    await page.locator('button[aria-label="Workset: active"]').click()
    await expect.poll(() => taskNodes(page).count()).toBe(before)
  })

  test('each filter and the search stay in the toolbar of a narrow pane', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 })
    await openTaskGraph(page)
    // The labels are longer than the pane: the filters scroll, in one row, and the search stays.
    const pane = (await page.locator('[role="main"]').boundingBox())!
    const search = (await page.getByLabel('Search tasks').boundingBox())!
    expect(search.x + search.width).toBeLessThanOrEqual(pane.x + pane.width)
    const states = await page.getByRole('group', { name: 'State filter' }).getByRole('button').all()
    for (const state of states) {
      await state.scrollIntoViewIfNeeded()
      const box = (await state.boundingBox())!
      expect(Math.abs(box.y + box.height / 2 - search.y - search.height / 2)).toBeLessThan(2)
      expect(box.x + box.width).toBeLessThanOrEqual(search.x)
    }
  })

  test('archive workset: an archived task NODE is hidden by default and rendered when enabled', async ({ page }) => {
    const project = await openTaskGraph(page)
    const { archiveTitle, activeTitle } = await discoverWorksetRoots(page, project.name)
    // There ARE archived tasks in this repo's data; fail loudly (not silent skip) if not.
    expect(archiveTitle, 'an archived root task with a unique title').toBeTruthy()
    expect(activeTitle, 'an active root task with a unique title').toBeTruthy()

    const archiveNode = nodeByTitle(page, archiveTitle!)
    const activeNode = nodeByTitle(page, activeTitle!)

    // Default (active+backlog): the archived node is NOT rendered; the active one is.
    await expect(activeNode).toHaveCount(1)
    await expect(archiveNode).toHaveCount(0)
    const defaultCount = await taskNodes(page).count()

    // Enable the archive workset → the archived node renders; the active one stays.
    await page.locator('button[aria-label="Workset: archive"]').click()
    await expect(page.locator('button[aria-label="Workset: archive"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(archiveNode).toHaveCount(1)
    await expect(activeNode).toHaveCount(1)
    expect(await taskNodes(page).count()).toBeGreaterThan(defaultCount)

    // Disabling it again hides the archived node; the active one remains.
    await page.locator('button[aria-label="Workset: archive"]').click()
    await expect(archiveNode).toHaveCount(0)
    await expect(activeNode).toHaveCount(1)
  })
})

test.describe('Task workspace (more rows than the view)', () => {
  const many = () => {
    const tasks: Record<string, ReturnType<typeof t>> = {}
    for (let g = 0; g < 20; g++) {
      const group = `g${g + 10}`
      tasks[group] = t(null, 'active', `Group ${g + 10}`)
      for (let i = 10; i < 21; i++) tasks[`${group}-${i}`] = t(group, 'active', `Step ${g + 10}.${i}`)
    }
    // An edge from one end to the other: in the middle, both of its rows are outside the view.
    tasks['g29-20']!.depends = ['g10-10']
    return tasks
  }
  const writeTasks = (tasks: object) =>
    writeFileSync(join(fixture.path, '.yaco/plan/tasks/tasks.json'), JSON.stringify(tasks))

  /** Scroll, and count the rows on screen in the same frame. */
  const rowsAfterScroll = (page: Page, top: number) => ganttScroll(page).evaluate(async (el, to) => {
    el.scrollTop = to
    await new Promise(requestAnimationFrame)
    const view = el.getBoundingClientRect()
    return [...el.querySelectorAll('[data-layer="nodes"] > g')].filter((row) => {
      const box = row.getBoundingClientRect()
      return box.bottom > view.top && box.top < view.bottom
    }).length
  }, top)

  test.beforeEach(() => writeTasks(many()))

  for (const layout of ['Stacked', 'Gantt'] as const) {
    test(`${layout}: only the rows near the view are in the DOM, and each place shows its rows at once`, async ({ page }) => {
      await openTaskGraph(page)
      if (layout === 'Gantt') await switchToGantt(page)
      await expect.poll(() => rowsAfterScroll(page, 0)).toBeGreaterThan(8)
      for (const top of [4000, 1e6, 0, 5000]) {
        expect(await rowsAfterScroll(page, top)).toBeGreaterThan(8)
        expect(await taskNodes(page).count()).toBeLessThan(80)
      }
      if (layout === 'Stacked') await expect(page.locator('[data-layer="edges"] > g > path')).toHaveCount(1)
      else expect(await ganttBars(page).count()).toBe(await taskNodes(page).count())

      await page.getByRole('button', { name: 'Collapse all groups' }).click()
      await expect(taskNodes(page)).toHaveCount(20)
      await expect(nodeById(page, 'g29')).toBeInViewport()
    })
  }

  test('the keys and the search go to rows that were not in the DOM', async ({ page }) => {
    await openTaskGraph(page)
    await nodeById(page, 'g10-10').click({ position: { x: 60, y: 18 } })
    await page.keyboard.press('End')
    await expect(nodeById(page, 'g29-20')).toBeInViewport()
    await expect(nodeById(page, 'g10-10')).toBeFocused()
    await expect(nodeById(page, 'g29-20')).toHaveAttribute('data-selected', 'true')
    await page.keyboard.press('Tab')
    await expect(nodeById(page, 'g10')).toBeInViewport()
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown')
    await expect(nodeById(page, 'g13-13')).toHaveAttribute('data-selected', 'true')
    await expect(nodeById(page, 'g13-13')).toBeInViewport()

    const search = page.locator('input[placeholder="Search tasks..."]')
    await search.fill('Step 25.14')
    await search.press('Enter')
    await expect(nodeById(page, 'g25-14')).toBeInViewport()
  })

  test('an update above the view keeps the rows in place', async ({ page }) => {
    await openTaskGraph(page)
    await rowsAfterScroll(page, 5000)
    const y = async () => (await nodeById(page, 'g20-15').boundingBox())!.y
    const before = await y()
    const heightBefore = await ganttScroll(page).evaluate(el => el.scrollHeight)
    const added = Array.from({ length: 30 }, (_, i) => [`g10-new-${i}`, t('g10', 'active', `New ${i}`)])
    writeTasks({ ...many(), ...Object.fromEntries(added) })
    await expect.poll(() => ganttScroll(page).evaluate(el => el.scrollHeight), { timeout: 10_000 }).toBeGreaterThan(heightBefore + 1000)
    expect(Math.abs(await y() - before)).toBeLessThan(2)
  })

  test('the filter menu fits on a narrow phone', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })
    const page = await context.newPage()
    try {
      await page.goto('/')
      await selectProject(page, fixture.name)
      await page.keyboard.press('Meta+Shift+t')
      await page.getByRole('button', { name: 'Stacked' }).tap()
      await page.getByRole('button', { name: 'Filter', exact: true }).tap()
      const chips = page.getByRole('group', { name: 'State filter' }).getByRole('button')
      await expect(chips).toHaveCount(5)
      for (const chip of await chips.all()) {
        const box = (await chip.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(350)
        expect(box.height).toBeGreaterThanOrEqual(26)
      }
    } finally { await context.close() }
  })

  test('a finger scrolls past the rows that were in the DOM', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    const page = await context.newPage()
    try {
      await page.goto('/')
      await selectProject(page, fixture.name)
      await page.keyboard.press('Meta+Shift+t')
      await page.getByRole('button', { name: 'Stacked' }).tap()
      await expect(taskNodes(page).first()).toBeVisible({ timeout: 15_000 })
      const cdp = await context.newCDPSession(page)
      const touch = (type: string, y?: number) =>
        cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: y === undefined ? [] : [{ x: 200, y }] })
      for (let swipe = 0; swipe < 8; swipe++) {
        await touch('touchStart', 700)
        for (let y = 650; y >= 200; y -= 50) await touch('touchMove', y)
        await touch('touchEnd')
      }
      await expect.poll(() => ganttScroll(page).evaluate(el => el.scrollTop)).toBeGreaterThan(2000)
      await expect(nodeById(page, 'g10-10')).toHaveCount(0)
      expect(await rowsAfterScroll(page, 3000)).toBeGreaterThan(8)
    } finally { await context.close() }
  })
})

test('a task shows the state of its agent, and its details open the worktree', async ({ page }) => {
  const agent = `w-${process.pid}-${Date.now() % 1e6}`
  const since = new Date(Date.now() - 60_000).toISOString()
  const seed = (status: 'processing' | 'blocked') => seedSession({
    handle: agent, status, statusEnteredAt: since, sessionPath: fixture.path, pid: process.pid,
    ...(status === 'blocked' ? { blockReason: 'permission' as const, notice: 'Run the import?' } : {}),
  })
  seed('processing')
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'task/eta', '.yaco/worktrees/eta'], { cwd: fixture.path })
  writeFileSync(join(fixture.path, '.yaco/plan/tasks/tasks.json'), JSON.stringify({
    ...TASK_GRAPH, 'eta-task': { ...TASK_GRAPH['eta-task'], state: 'running', agents: [agent, 'w-gone'], worktree: 'eta' },
  }))
  await openTaskGraph(page)
  const row = nodeById(page, 'eta-task')
  await expect(row.locator('[data-agent-mark="works"]')).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('[data-agent-mark="gone"]')).toHaveCount(1)
  await expect(page.getByLabel('Filter: running')).toHaveText('running1')
  seed('blocked')
  await expect(row.locator('[data-agent-mark="waits"]')).toBeVisible({ timeout: 10_000 })
  await row.dblclick()
  const details = page.getByRole('complementary', { name: 'Task details' })
  await expect(details).toContainText('Needs approval')
  await expect(details).toContainText('Run the import?')
  await details.getByRole('button', { name: 'Show Files' }).click()
  await expect(page.getByText('task/eta').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Tasks', exact: true }).or(page.locator('[data-tab-kind="tasks"]')).first()).toBeVisible()
})

test('a phone starts with Now: a tap opens the details, and back comes home from the files', async ({ browser }) => {
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'task/zeta', '.yaco/worktrees/zeta'], { cwd: fixture.path })
  writeFileSync(join(fixture.path, '.yaco/plan/tasks/tasks.json'), JSON.stringify({
    ...TASK_GRAPH, 'zeta-task': { ...TASK_GRAPH['zeta-task'], state: 'running', worktree: 'zeta' },
  }))
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  try {
    await page.goto('/')
    await selectProject(page, fixture.name)
    await page.getByRole('button', { name: 'Editor', exact: true }).tap()
    await page.getByRole('button', { name: 'Tasks', exact: true }).tap()
    const row = page.getByRole('region', { name: 'Nobody works on it' }).getByRole('button', { name: 'Zeta Task' })
    await expect(row).toBeVisible({ timeout: 15_000 })
    expect((await row.boundingBox())!.height).toBe(26)
    await row.tap()
    const details = page.getByRole('complementary', { name: 'Task details' })
    await details.getByRole('button', { name: 'Show Files' }).tap()
    await expect(page.getByRole('button', { name: 'Worktree: task/zeta' })).toBeVisible()
    await expect(details).toHaveCount(0)
    await page.getByRole('treeitem').filter({ hasText: 'README.md' }).tap()
    await expect(page.getByRole('treeitem')).toHaveCount(0)
    await page.goBack()
    await expect(page.getByRole('button', { name: 'Worktree: task/zeta' })).toBeVisible()
    await page.goBack()
    await expect(details).toBeVisible()
    await page.goBack()
    await expect(details).toHaveCount(0)
    await expect(row).toBeVisible()

    await page.getByRole('button', { name: 'Stacked' }).tap()
    await page.reload()
    await expect(nodeById(page, 'zeta-task')).toBeVisible({ timeout: 15_000 })
  } finally { await context.close() }
})
