import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession } from './helpers/chat'
import { activityPanel, allGroups, groupTab, openFileViaSearch, provisionWorkspace, type FixtureProject } from './helpers/workspace'

// A file name in a chat opens where documents are open, in each arrangement, and never by a side.

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')
test.use({ viewport: { width: 1440, height: 900 } })
test.describe.configure({ mode: 'parallel' })

let project: FixtureProject
let session: FakeSession
const chat = (page: Page) => page.getByTestId('chat-scroller')
const lineOf = (page: Page, n: number) => allGroups(page).nth(n).locator('.cm-activeLine')

test.beforeEach(async ({ page, request }) => {
  project = await provisionWorkspace(page, request, { files: { 'open.ts': 'open\n', 'cart.ts': 'one\ntwo\nthree\n' } })
  session = new FakeSession(project, 'claude')
  session.cwd = project.path
  session.write('assistant', 'See `cart.ts:3`.')
})
test.afterEach(async () => { try { session.dispose() } finally { await project.dispose() } })

const showSession = async (page: Page) => {
  await activityPanel(page).getByText(session.name, { exact: true }).click()
  await page.getByRole('button', { name: 'Show chat', exact: true }).click()
}

for (const [name, split, at] of [
  ['the second of two columns', 'split-group-right', 1],
  ['the first of two columns', 'split-group-right', 0],
  ['the upper of two rows', 'split-group-down', 0],
] as const) test(`a session in ${name} stays`, async ({ page }) => {
  await openFileViaSearch(page, 'open.ts')
  await page.getByTestId(split).click() // Both groups show the file now.
  await groupTab(allGroups(page).nth(at), 'open.ts').click()
  await showSession(page)
  await chat(page).getByText('cart.ts:3', { exact: true }).click()
  await expect(lineOf(page, 1 - at)).toHaveText('three')
  await expect(chat(page)).toBeVisible()
  await expect(allGroups(page)).toHaveCount(2)
})

test('with one group the file opens in it', async ({ page }) => {
  await showSession(page)
  await chat(page).getByText('cart.ts:3', { exact: true }).click()
  await expect(lineOf(page, 0)).toHaveText('three')
  await expect(allGroups(page)).toHaveCount(1)
})
