import { test, expect, type Page } from '@playwright/test'
import {
  activityPanel, createFixtureProject, seedSession, seedSessionIdleEvent, selectProject, waitForAppReady,
  type FixtureProject, type SeedSessionOpts,
} from './helpers/workspace'

let project: FixtureProject
let other: FixtureProject
let tag: string
const since = new Date(Date.now() - 5 * 60_000).toISOString()

function seed(name: string, status: SeedSessionOpts['status'], over: Partial<SeedSessionOpts> = {}): string {
  return seedSession({ handle: `${name}-${tag}`, status, statusEnteredAt: since, createdAt: since, sessionPath: project.path, spawnedBy: 'user:web', pid: process.pid, ...over })
}

const rows = (page: Page) => activityPanel(page).locator('.session-row')
const row = (page: Page, name: string) => rows(page).filter({ hasText: `${name}-${tag}` })

test.beforeEach(async ({ page, request }) => {
  project = await createFixtureProject(request)
  other = await createFixtureProject(request, { name: `other-${project.name}` })
  tag = `${process.pid}${Date.now() % 1e6}`
  const lead = seed('lead', 'processing')
  const child = seed('child', 'idle', { sessionPath: other.path, parentSession: lead, notice: 'The part is done.' })
  seed('grandchild', 'processing', { sessionPath: '/no/project/tools', parentSession: child, spawnedBy: 'agent' })
  seedSessionIdleEvent(other.name, child, since)
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await expect(rows(page)).toHaveCount(3, { timeout: 15_000 })
})

test.afterEach(async () => {
  await project.dispose()
  await other.dispose()
})

test('a child of another project is below its parent with the name of its project, and at home', async ({ page }) => {
  await expect(rows(page).nth(0)).toContainText('lead')
  await expect(rows(page).nth(1).getByLabel(`project ${other.name}`)).toBeVisible()
  await expect(rows(page).nth(2).getByLabel('project tools')).toBeVisible()
  await expect(row(page, 'lead').getByLabel(/^project /)).toHaveCount(0)
  if (process.env.SHOTS) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((name) => { document.documentElement.dataset.theme = name }, theme)
      await activityPanel(page).screenshot({ path: `${process.env.SHOTS}/child-${theme}.png` })
    }
  }
  await selectProject(page, other.name)
  await expect(rows(page)).toHaveCount(2)
  await expect(row(page, 'lead')).toHaveCount(0)
  await expect(rows(page).nth(0).getByLabel(/^project /)).toHaveCount(0)
})

test('in a narrow line the name of the project gives way to that of the session', async ({ page }) => {
  const long = seed('a-child-with-a-name-that-is-longer-than-the-line', 'processing', { sessionPath: other.path, parentSession: `lead-${tag}` })
  const short = seed('part', 'processing', { sessionPath: other.path, parentSession: `lead-${tag}` })
  const place = (name: string) => rows(page).filter({ hasText: name }).getByTitle(other.name).locator('.truncate')
  const cut = (name: string) => rows(page).filter({ hasText: name }).locator('.truncate').first().evaluate(el => el.scrollWidth - el.clientWidth)
  await expect(place(long)).toHaveCount(1)
  await expect(place(short)).toHaveCount(1)
  expect(await cut(long)).toBeGreaterThan(0)
  expect(await place(long).evaluate(el => el.clientWidth)).toBe(0)
  expect(await cut(short)).toBe(0)
  expect(await place(short).evaluate(el => el.clientWidth)).toBeGreaterThan(20)
})

test('a new state of the child arrives, also of one in no project', async ({ page }) => {
  const child = seed('child', 'blocked', { sessionPath: other.path, parentSession: `lead-${tag}`, blockReason: 'permission' })
  await expect(row(page, 'child').first()).toContainText('Needs approval', { timeout: 5_000 })
  seed('grandchild', 'crashed', { sessionPath: '/no/project/tools', parentSession: child, exitCode: 1 })
  await expect(row(page, 'grandchild')).toContainText('Crashed (exit 1)', { timeout: 5_000 })
})

test('a child that is open here is read at home', async ({ page }) => {
  const homeBadge = page.locator('button', { hasText: other.name }).getByText('1', { exact: true })
  await expect(rows(page).nth(1).getByLabel('Your turn')).toBeVisible()
  await expect(homeBadge).toBeVisible()
  await rows(page).nth(1).click()
  await expect(homeBadge).toHaveCount(0, { timeout: 10_000 })
  await expect(rows(page).nth(1).getByLabel('Your turn')).toHaveCount(0)
})
