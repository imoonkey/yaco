import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { groupTab, provisionWorkspace, type FixtureProject } from './helpers/workspace'

// The real path: dialog → /api/schedules → this checkout's `yaco agent start` → a tmux
// session of the stub codex. The time of a run is in the unit tests, with a fake clock.

const SIZES = [
  { title: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
  { title: 'phone', use: { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true } },
]

let project: FixtureProject | undefined
const listSchedules = async (request: APIRequestContext) =>
  ((await (await request.get('/api/schedules')).json()) as { schedules: { id: string; project: string }[] }).schedules.filter((s) => s.project === project!.name)

test.afterEach(async ({ request }) => {
  if (!project) return
  try {
    for (const { id } of await listSchedules(request)) {
      const res = await request.delete(`/api/schedules/${id}`, { headers: { 'Content-Type': 'application/json' } })
      expect(res.ok(), await res.text()).toBe(true)
    }
  } finally {
    await project.dispose()
    project = undefined
  }
})

const dialog = (page: Page) => page.getByRole('dialog')
const openDialog = (page: Page) => page.getByRole('button', { name: 'Schedules', exact: true }).click()

for (const { title, use } of SIZES) {
  test.describe(title, () => {
    test.use(use)

    test('create, turn off and on, run now, change and delete a schedule', async ({ page, request }) => {
      test.skip(!ephemeralYacoHome(), 'starts a session: needs the isolated server and its stub provider')
      project = await provisionWorkspace(page, request)
      const name = `check-${title}`
      const row = dialog(page).getByRole('listitem').filter({ hasText: name })

      await openDialog(page)
      await page.getByRole('button', { name: 'New schedule' }).click()
      await page.getByLabel('Name').fill(name)
      await page.getByRole('combobox', { name: 'Agent', exact: true }).selectOption('codex')
      await page.getByLabel('Prompt').fill("Look at the new issues.\nSay what's urgent.")
      await page.getByRole('combobox', { name: 'When', exact: true }).selectOption('hourly')
      await expect(dialog(page).getByText('The sessions of the last 3 runs stay open')).toBeVisible()
      await page.getByRole('combobox', { name: 'Session', exact: true }).selectOption('same')
      await expect(dialog(page).getByText('Its context grows with each run')).toBeVisible()
      await page.getByRole('combobox', { name: 'When', exact: true }).selectOption('weekly')
      await page.getByRole('combobox', { name: 'Day', exact: true }).selectOption('Thursday')
      await page.getByLabel('Time').fill('14:05')
      await page.getByRole('button', { name: 'Save' }).click()

      await expect(row).toContainText(project.name)
      await expect(row).toContainText(/Next Thu/)
      await expect(row).toContainText('Never ran')
      await expect(row).toContainText('same session')

      const onOff = row.getByRole('switch')
      await onOff.click()
      await expect(onOff).toHaveAttribute('aria-checked', 'false')
      await expect(row).not.toContainText('Next')
      await onOff.click()
      await expect(row).toContainText(/Next Thu/)

      // Nothing is cut off: the dialog and its last button are on the screen.
      const width = page.viewportSize()!.width
      const box = (await row.getByRole('button', { name: `Run ${name} now` }).boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width)

      await row.getByRole('button', { name: `Run ${name} now` }).click()
      const link = row.getByRole('button', { name: 'Open session' })
      await expect(link).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: `Run ${name} now` }).click()
      await expect(page.getByText(/already started in this minute|last run still works/)).toBeVisible()
      await link.click()
      await expect(dialog(page)).toHaveCount(0)
      const sessions = await (await request.get(`/api/sessions?project=${project.name}`)).json() as { name: string }[]
      expect(sessions.map((s) => s.name)).toEqual([expect.stringMatching(new RegExp(`^${name}-\\d{4}-\\d{4}$`))])
      // A desktop shows the session in a tab, a phone in the Terminal pane.
      await expect(title === 'phone' ? page.getByText(sessions[0].name) : groupTab(page, sessions[0].name)).toBeVisible()

      if (title === 'phone') await page.getByRole('button', { name: 'Browse', exact: true }).click()
      await openDialog(page)
      await row.getByRole('button', { name }).first().click()
      await expect(page.getByRole('combobox', { name: 'When', exact: true })).toHaveValue('weekly')
      await expect(page.getByRole('combobox', { name: 'Session', exact: true })).toHaveValue('same')
      await expect(page.getByRole('combobox', { name: 'Day', exact: true })).toHaveValue('4')
      await page.getByRole('combobox', { name: 'When', exact: true }).selectOption('custom')
      await expect(page.getByLabel('Cron')).toHaveValue('5 14 * * 4')
      // An agent turns it off while the form is open. A save keeps that.
      const [{ id }] = await listSchedules(request)
      await request.patch(`/api/schedules/${id}`, { data: { enabled: false, cron: '05 14 * * 4' } })
      await page.getByLabel('Prompt').fill('A new prompt')
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(onOff).toHaveAttribute('aria-checked', 'false')
      await row.getByRole('button', { name }).first().click()
      await expect(page.getByLabel('Prompt')).toHaveValue('A new prompt')
      await page.getByRole('combobox', { name: 'When', exact: true }).selectOption('custom')
      await page.getByLabel('Cron').fill('61 * * * *')
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(dialog(page).getByRole('alert')).toContainText('not a cron text')
      await page.getByRole('button', { name: 'Delete' }).click()
      await page.getByRole('button', { name: 'Delete' }).last().click()
      await expect(dialog(page).getByText('No schedules')).toBeVisible()
    })
  })
}
