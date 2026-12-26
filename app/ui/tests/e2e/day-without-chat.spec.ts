import { test, expect } from '@playwright/test'
import { createFixtureProject, explorerRow, groupTab, openPinnedFile, selectProject, type FixtureProject } from './helpers/workspace'
import { DEVICES } from './helpers/chat'

// What the user set up stays when they look at something else and come back.

const LINES = Array.from({ length: 30 }, (_, i) => `needle ${i}`).join('\n')
let project: FixtureProject
let other: FixtureProject
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request, { files: { 'docs/deep/one.md': '# One\n', 'docs/deep/two.md': '# Two\n', 'docs/deep/three.md': '# Three\n', 'a.txt': LINES, 'b.txt': LINES } })
  other = await createFixtureProject(request)
})
test.afterEach(async () => { await project.dispose(); await other.dispose() })

test('a file opens beside another one, and the folders and the page view stay', async ({ page }) => {
  await page.goto('/')
  await selectProject(page, project.name)
  await openPinnedFile(page, 'a.txt')
  await explorerRow(page, 'docs').click()
  await explorerRow(page, 'deep').click()
  await explorerRow(page, 'one.md').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open beside' }).click()
  await expect(page.locator('[data-group-id]')).toHaveCount(2)
  await expect(groupTab(page, 'a.txt')).toBeVisible()
  await expect(groupTab(page, 'docs/deep/one.md')).toBeVisible()

  await selectProject(page, other.name)
  await expect(explorerRow(page, 'docs')).toHaveCount(0)
  await selectProject(page, project.name)
  await expect(explorerRow(page, 'two.md')).toBeVisible()

  await explorerRow(page, 'two.md').click()
  await page.getByRole('button', { name: 'Preview', exact: true }).last().click()
  await expect(page.getByRole('heading', { name: 'Two' })).toBeVisible()
  await explorerRow(page, 'three.md').click()
  await expect(page.getByRole('heading', { name: 'Three' })).toBeVisible()
})

test.describe('on a phone', () => {
  test.use(DEVICES.phone)
  test('a search shows many results, and is there again after a look at one', async ({ page }) => {
    await page.goto('/')
    await selectProject(page, project.name)
    await page.getByRole('button', { name: 'Search in files' }).tap()
    await page.getByRole('textbox', { name: 'Search in files...' }).fill('needle')
    const row = page.getByText('needle 9', { exact: true }).first()
    await expect(row).toBeInViewport()
    await row.tap()
    await expect(page.getByTestId('mobile-editor-tabs')).toBeVisible()
    await page.getByRole('button', { name: 'Browse', exact: true }).tap()
    await expect(page.getByRole('textbox', { name: 'Search in files...' })).toHaveValue('needle')
    await expect(page.getByText('needle 9', { exact: true }).first()).toBeInViewport()
  })
})
