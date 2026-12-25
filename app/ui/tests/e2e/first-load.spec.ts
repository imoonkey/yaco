import { test, expect } from '@playwright/test'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

let project: FixtureProject
test.beforeEach(async ({ request }) => { project = await createFixtureProject(request) })
test.afterEach(async () => { await project.dispose() })

test('the lists of the first view do not wait for the script, and the script takes their answers', async ({ page }) => {
  await page.addInitScript(name => localStorage.setItem('yaco-ui-state', JSON.stringify({ project: name })), project.name)
  let release = () => {}
  const lists = new Promise<void>(resolve => { release = resolve })
  await page.route('**/assets/index-*.js', async route => { await lists; await route.continue() })
  const asked = Promise.all([
    page.waitForResponse('**/api/projects'),
    page.waitForResponse(`**/api/sessions?project=${encodeURIComponent(project.name)}`),
  ])
  await page.goto('/', { waitUntil: 'commit' })
  await asked
  release()
  await expect(page.getByRole('button', { name: project.name }).first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => Object.keys(window.__ahead ?? { none: 1 })), { timeout: 5000 }).toEqual([])
})
