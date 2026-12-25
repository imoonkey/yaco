import { test, expect, type Page } from '@playwright/test'
import { createFixtureProject, type FixtureProject } from './helpers/workspace'

let project: FixtureProject
test.beforeEach(async ({ request }) => { project = await createFixtureProject(request) })
test.afterEach(async () => { await project.dispose() })

/** Who asked for the URL, in order: `link` is index.html, `fetch` a script. */
const askers = (page: Page, path: string) => page.evaluate(
  path => performance.getEntriesByType('resource')
    .filter(entry => entry.name.endsWith(path))
    .map(entry => (entry as PerformanceResourceTiming).initiatorType),
  path)

test('the lists of the first view do not wait for the script, and the script takes their answers', async ({ page }) => {
  await page.addInitScript(name => localStorage.setItem('yaco-ui-state', JSON.stringify({ project: name })), project.name)
  await page.goto('/')
  await expect(page.getByRole('button', { name: project.name }).first()).toBeVisible()
  await page.waitForLoadState('load')
  expect((await askers(page, `/api/sessions?project=${encodeURIComponent(project.name)}`))[0]).toBe('link')
  expect((await askers(page, '/api/projects'))[0]).toBe('link')
})
