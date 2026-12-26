import { test, expect } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { activityPanel, allGroups, createFixtureProject, groupBody, groupTab, onlyOwnInBell, runTag, type FixtureProject } from './helpers/workspace'

// Where a session opens, how it is named before it has a name, and what stays of its questions.

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const TASK = 'Fix the total of an empty last line, and look for the same fault in the other reports of the month'
const QUESTIONS = [
  { header: 'Storage', question: 'Where should the budgets be stored?', multiSelect: false, options: [{ label: 'Own file', description: 'Easy to edit by hand' }, { label: 'In the ledger', description: 'One file for all' }] },
  { header: 'Months', question: 'Which months count?', multiSelect: false, options: [{ label: 'Each month', description: 'Of the ledger' }, { label: 'This month', description: 'Only' }] },
]
const madeName = () => `claude-noble-smooth-cipher-${runTag().replace(/[^a-f0-9]/g, '').padStart(6, '0').slice(-6)}`

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let one: FakeSession
    let made: FakeSession

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request, { files: { 'docs/plan.md': '# The plan\n\nSteps.\n' } })
      one = new FakeSession(project, 'claude')
      one.cwd = project.path
      made = new FakeSession(project, 'claude', madeName())
      made.write('user', TASK)
      made.write('assistant', 'Done.')
    })
    test.afterEach(async () => { one.dispose(); made.dispose(); await project.dispose() })

    test('a session with a made name goes by its task', async ({ page }) => {
      await onlyOwnInBell(page, project) // A notice of another test would lie over the title.
      await openChat(page, project, one, device)
      if (device === 'phone') await page.getByRole('button', { name: one.name, exact: true }).tap()
      const row = page.locator('.session-row', { hasText: TASK })
      await expect(row).toContainText(new RegExp(`^${TASK}`))
      await (device === 'phone' ? row.tap() : row.click())
      const title = device === 'phone' ? page.getByRole('button', { name: TASK, exact: true }) : page.getByTestId('group-tab').filter({ hasText: TASK })
      await expect(title).toBeVisible()
    })

    test('a session with a made name goes by its task in the notice, the bell and the next-up pill', async ({ page }) => {
      await onlyOwnInBell(page, project)
      await openChat(page, project, one, device)
      made.setStatus('blocked', { blockReason: 'permission', notice: 'Bash: npm test' })
      const notice = page.locator('[data-testid="mobile-notice"], [data-sonner-toast]')
      await expect(notice.filter({ hasText: TASK })).toBeVisible({ timeout: 15_000 })
      await expect(notice.filter({ hasText: made.name })).toHaveCount(0)
      if (device === 'desktop') {
        const [box, send] = [await notice.filter({ hasText: TASK }).boundingBox(), await page.locator('[data-testid="chat-view"] textarea').boundingBox()]
        expect(box!.x, 'beside the composer').toBeGreaterThanOrEqual(send!.x + send!.width)
        await expect(page.locator('.next-up')).toContainText(TASK)
      }
      await page.getByRole('button', { name: /^Notifications/ }).first().click()
      const row = page.locator('.notif-row', { hasText: TASK })
      await expect(row).toContainText('Needs approval')
      await row.click()
      const title = device === 'phone' ? page.getByRole('button', { name: TASK, exact: true }) : page.getByTestId('group-tab').filter({ hasText: TASK })
      await expect(title).toBeVisible()
    })

    test('an answered question is one row, and opens to its options', async ({ page }) => {
      one.write('user', 'Plan the budgets')
      one.answered(QUESTIONS, { 'Where should the budgets be stored?': 'Own file', 'Which months count?': 'Each month' })
      one.write('assistant', 'I wrote the plan.')
      await openChat(page, project, one, device)
      const rows = page.getByTestId('chat-answered')
      await expect(rows).toHaveCount(2)
      await expect(page.getByText('In the ledger')).toHaveCount(0)
      for (const [i, answer] of ['Own file', 'Each month'].entries()) {
        await expect(rows.nth(i).getByText(answer)).toBeInViewport()
        expect((await rows.nth(i).boundingBox())!.height).toBeLessThanOrEqual(36)
      }
      await rows.first().getByRole('button').click()
      await expect(rows.first()).toContainText('In the ledger')
      await expect(rows.first()).not.toContainText('This month')
    })
  })
}

test.describe('a document beside a session', () => {
  test.use(DEVICES.desktop)
  test('stays when another session is chosen', async ({ page, request }) => {
    const project = await createFixtureProject(request, { files: { 'docs/plan.md': '# The plan\n\nSteps.\n' } })
    const [one, two] = [new FakeSession(project, 'claude'), new FakeSession(project, 'claude')]
    try {
      one.cwd = project.path
      one.write('assistant', 'Read `docs/plan.md`.')
      two.write('assistant', 'The second one.')
      await openChat(page, project, one, 'desktop')
      await page.getByText('docs/plan.md', { exact: true }).click()
      await expect(groupTab(page, 'docs/plan.md')).toBeVisible()
      await page.getByRole('button', { name: 'Split group right', exact: true }).click()
      await expect(allGroups(page)).toHaveCount(2)
      const [left, right] = [allGroups(page).first(), allGroups(page).last()]
      await left.getByTestId('group-tab').filter({ hasText: one.name }).click()
      await expect(left.getByTestId('chat-view')).toBeVisible()
      await right.getByText('The plan').first().click()
      await activityPanel(page).getByText(two.name, { exact: true }).click()
      await expect(left.getByText('The second one.')).toBeVisible()
      await expect(groupBody(right, 'editor')).toBeVisible()
    } finally {
      one.dispose()
      two.dispose()
      await project.dispose()
    }
  })
})
