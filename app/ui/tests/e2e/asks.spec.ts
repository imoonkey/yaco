import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { createFixtureProject, projectsSectionBody, requireEphemeralHome, seedSession, waitForAppReady, type FixtureProject } from './helpers/workspace'

// A question that an agent filed with `yaco agent ask`, from its file to the row in the bell.

test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes session files')

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
let project: FixtureProject
let handle: string
let files: string[]

function file(id: string, question: string, options: { label: string; final?: true }[], otherwise: string, minutes: number): void {
  const dir = join(requireEphemeralHome(), 'asks')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `seed-${handle}.${id}.json`)
  writeFileSync(path, JSON.stringify({ sessionId: `seed-${handle}`, id, at: minutesAgo(minutes), question, options, otherwise }))
  files.push(path)
}

test.beforeEach(async ({ request }, { workerIndex }) => {
  files = []
  project = await createFixtureProject(request)
  handle = `shop-lead-${workerIndex}-${Date.now() % 100_000}`
  seedSession({ handle, sessionPath: project.path, status: 'processing', statusEnteredAt: minutesAgo(200), spawnedBy: 'user:web', pid: process.pid })
  file('merge-12', 'Merge pull request 12 (new cache)? It goes to the customers at once.', [{ label: 'Merge now' }, { label: 'Do not merge' }], 'it stays open', 120)
  file('images', 'Delete 60 old images (140 GB) on the build server? It has 27 GB free.', [{ label: 'List them first' }, { label: 'Delete them, final', final: true }, { label: 'Keep them' }], 'they stay', 40)
})
test.afterEach(async () => {
  for (const path of files) rmSync(path, { force: true })
  rmSync(join(requireEphemeralHome(), 'sessions', `${handle}.json`), { force: true })
  await project.dispose()
})

const row = (page: Page, text: string) => page.locator('.notif-row').filter({ hasText: handle }).filter({ hasText: text })

async function openBell(page: Page): Promise<void> {
  // In its own project: another test that removes the open one would close the bell.
  await page.addInitScript((name) => localStorage.setItem('yaco-ui-state', JSON.stringify({ project: name })), project.name)
  await page.goto('/')
  await waitForAppReady(page)
  await page.getByRole('button', { name: 'Notifications', exact: true }).click()
  await expect(row(page, 'Merge pull request 12')).toBeVisible()
}

for (const [device, use] of Object.entries({ desktop: {}, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } })) {
  test.describe(device, () => {
    test.use(use)

    test('a question has its buttons and says what no answer means', async ({ page }) => {
      await openBell(page)
      await expect(row(page, 'Merge pull request 12').getByRole('button', { name: 'Merge now' })).toBeVisible()
      await expect(row(page, 'Delete 60 old images')).toContainText('No answer: they stay')
      await expect(row(page, 'Delete 60 old images').getByRole('button')).toHaveText(['', 'List them first', 'Delete them, final', 'Keep them', ' Write an answer'])
    })

    if (device === 'phone') test('the panel takes the height of the phone, but for a toast', async ({ page }) => {
      for (let i = 0; i < 3; i++) file(`more-${i}`, `Question ${i} of a long list, which is there to fill the panel?`, [{ label: 'Yes' }, { label: 'No' }], 'nothing', 10)
      await openBell(page)
      await expect.poll(async () => (await page.locator('.rounded-xl.w-\\[340px\\]').boundingBox())?.height).toBeCloseTo(844 - 180, 1)
    })

    if (device === 'desktop') test('"Mark All Read" of the project leaves a question, and its session stays at work', async ({ page }) => {
      const crashed = `${handle}-down`
      seedSession({ handle: crashed, sessionPath: project.path, status: 'crashed', exitCode: 1, statusEnteredAt: minutesAgo(1), spawnedBy: 'user:web' })
      await openBell(page)
      await expect(page.locator('.notif-row').filter({ hasText: 'Merge pull' }).filter({ hasText: handle })).toHaveCount(1)
      await expect(page.locator('.next-up').filter({ hasText: 'Merge pull' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      // While the panel slides out, a click on the bell still counts as a close.
      await expect(page.locator('.rounded-xl.w-\\[340px\\]')).toHaveCount(0)
      await projectsSectionBody(page).getByText(project.name, { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Mark All Read' }).click()
      await page.getByRole('button', { name: 'Notifications', exact: true }).click()
      await expect(page.locator('.notif-row').filter({ hasText: crashed }).getByRole('button', { name: 'Dismiss' })).toHaveCount(0)
      await expect(row(page, 'Merge pull request 12')).toBeVisible()
    })

    test('the X and a close by the agent take the row away', async ({ page }) => {
      await openBell(page)
      await row(page, 'Merge pull request 12').getByRole('button', { name: 'Dismiss' }).click()
      await expect(row(page, 'Merge pull request 12')).toHaveCount(0)
      rmSync(files[1]!)
      await expect(row(page, 'Delete 60 old images')).toHaveCount(0)
    })
  })
}
