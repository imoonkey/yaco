import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { activityPanel, createFixtureProject, provisionWorkspace, type FixtureProject } from './helpers/workspace'

// From a session that worked in a worktree to what it changed there, and back.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64')
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('')
const rows = (page: Page) => page.getByTestId('git-change-item')
const changed = (page: Page) => rows(page).evaluateAll(all => all.map(row => (row as HTMLElement).dataset.changePath))
const diff = (page: Page) => page.getByTestId('diff-scroller')

for (const device of ['desktop', 'phone'] as Device[]) {
  test.describe(device, () => {
    test.use(DEVICES[device])
    let project: FixtureProject
    let session: FakeSession
    let tree: string

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request, { files: { 'old.txt': lines(30), 'app.txt': lines(60) } })
      tree = join(project.path, '.yaco/worktrees/fix')
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
      git(project.path, 'worktree', 'add', '-q', '-b', 'task/fix', tree)
      writeFileSync(join(project.path, 'of-main.txt'), 'later\n')
      git(project.path, 'add', 'of-main.txt')
      git(project.path, 'commit', '-qm', 'main moves on')
      renameSync(join(tree, 'old.txt'), join(tree, 'moved.txt'))
      writeFileSync(join(tree, 'moved.txt'), lines(30).replace('line 9\n', 'line nine\n'))
      git(tree, 'add', '-A')
      git(tree, 'commit', '-qm', 'move')
      writeFileSync(join(tree, 'app.txt'), lines(60).replace('line 40\n', 'line forty\n'))
      writeFileSync(join(tree, '图.png'), PNG)
      session = new FakeSession({ ...project, path: tree }, 'claude')
      session.cwd = tree
      for (let i = 0; i < 30; i++) session.write('assistant', `Reply ${i}`)
    })
    test.afterEach(async () => {
      session?.dispose()
      await project?.dispose()
    })

    test('one click shows all that the agent changed, then file by file', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await openChat(page, project, session, device)
      await page.getByRole('button', { name: 'Show changes in fix' }).click()
      await expect.poll(() => changed(page)).toEqual(['app.txt', 'moved.txt', '图.png'])
      for (let i = 0; i < 3; i++) await expect(rows(page).nth(i)).toBeInViewport()

      await rows(page).first().click()
      await expect(diff(page)).toContainText('line forty')
      // The agent changes the same line again.
      writeFileSync(join(tree, 'app.txt'), lines(60).replace('line 40\n', 'line 4T\n'))
      await expect(diff(page)).toContainText('line 4T')

      await diff(page).locator('[data-line="40"]').last().click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('app.txt:40')

      await page.getByRole('button', { name: 'Next file' }).click()
      await expect(diff(page)).toContainText('line nine')
      await expect(diff(page)).not.toContainText('line 20')
      await page.getByRole('button', { name: 'Next file' }).click()
      await expect(page.getByAltText('Image preview')).toBeVisible()
      await page.getByRole('button', { name: 'Previous file' }).click()
      await expect(diff(page)).toContainText('line nine')

      if (device === 'phone') {
        await page.goBack()
        await expect(rows(page).first()).toBeInViewport()
        await page.goBack()
        await expect(page.getByTestId('chat-view')).toBeVisible()
      }
    })

    if (device === 'desktop') {
      test('the click gives Changes half of the column, but keeps a size that the user set', async ({ page }) => {
        await openChat(page, project, session, device)
        const panel = page.locator('[data-panel-leaf="changes"]')
        const height = async () => (await panel.boundingBox())!.height
        const show = () => page.getByRole('button', { name: 'Show changes in fix' }).click()
        const exit = () => page.getByRole('button', { name: 'Exit compare mode' }).click()
        const stored = await height()
        await show()
        await expect.poll(height).toBeGreaterThan(350)
        await exit()
        await expect.poll(height).toBeCloseTo(stored, 0)

        const { x, y, width } = (await panel.boundingBox())!
        await page.mouse.move(x + width / 4, y - 1)
        await page.mouse.down()
        await page.mouse.move(x + width / 4, y - 61, { steps: 6 })
        await page.mouse.up()
        await expect.poll(height).toBeCloseTo(stored + 60, -1)
        const set = await height()
        await page.waitForTimeout(700) // the layout is saved after 300 ms
        await page.reload()
        await show()
        await expect(rows(page).first()).toBeVisible()
        expect(await height()).toBeCloseTo(set, -1)
      })
    }

    test('the menu of a session leads to its changes', async ({ page }) => {
      await openChat(page, project, session, device)
      if (device === 'phone') await page.getByText('Browse', { exact: true }).click()
      const list = device === 'phone' ? page.getByTestId('mobile-browse') : activityPanel(page)
      await list.getByText(session.name, { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Show changes' }).click()
      await expect.poll(() => changed(page)).toEqual(['app.txt', 'moved.txt', '图.png'])
    })
  })
}

test('a slow git shows its comparison while an agent goes on writing', async ({ page, request }) => {
  const project = await provisionWorkspace(page, request, { files: { 'app.txt': 'one\n' } })
  writeFileSync(join(project.path, '.git/e2e-slow'), '')
  let n = 0
  const writes = setInterval(() => writeFileSync(join(project.path, 'app.txt'), `${n++}\n`), 300)
  try {
    await page.getByRole('button', { name: 'Compare refs' }).click()
    await expect(rows(page)).toHaveCount(0)
    await expect.poll(() => changed(page), { timeout: 8_000 }).toEqual(['app.txt'])
    await rows(page).first().click()
    await expect(diff(page)).toBeVisible()
  } finally {
    clearInterval(writes)
    await project.dispose()
  }
})
