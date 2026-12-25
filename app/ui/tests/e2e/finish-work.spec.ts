import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEVICES, type Device } from './helpers/chat'
import { createFixtureProject, requireEphemeralHome, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The work of an agent ends in a terminal: what the page shows of the commit, the conflict and the cleanup.

const CLI = fileURLToPath(new URL('../../../../cli/bin/yaco.mjs', import.meta.url))
const row = (page: Page, branch: string) => page.getByRole('option').filter({ hasText: branch })
const picker = (page: Page) => page.getByRole('button', { name: /^(Select worktree|Worktree: )/ }).last()

for (const device of ['desktop', 'phone'] as Device[]) {
  test.describe(device, () => {
    test.use({ ...DEVICES[device], permissions: ['clipboard-read', 'clipboard-write'] })
    let project: FixtureProject
    let tree: string
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
    const worktree = (...args: string[]) => execFileSync(process.execPath, [CLI, 'worktree', ...args], {
      cwd: project.path, stdio: 'pipe', env: { ...process.env, YACO_HOME: requireEphemeralHome() },
    })
    const shot = async (page: Page, name: string) => {
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${device}-${name}.png` })
    }

    test.beforeEach(async ({ page, request }) => {
      project = await createFixtureProject(request, { files: { 'math.js': 'base\n' } })
      worktree('create', 'docs')
      tree = join(project.path, '.yaco/worktrees/docs')
      writeFileSync(join(tree, 'math.js'), 'docs\n')
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
    })
    test.afterEach(() => project?.dispose())

    test('a commit and a merge show at once, and a stopped rebase shows its branch and its files', async ({ page }) => {
      await picker(page).click()
      const docs = row(page, 'task/docs')
      await expect(docs).toBeVisible()
      git(tree, 'commit', '-qam', 'docs')
      await expect(docs).toContainText('↑1', { timeout: 5_000 })

      writeFileSync(join(project.path, 'math.js'), 'main\n')
      git(project.path, 'commit', '-qam', 'main')
      await docs.click()
      expect(() => git(tree, 'rebase', 'main')).toThrow()
      const current = page.getByRole('button', { name: 'Worktree: task/docs' })
      await expect(current).toContainText('rebasing', { timeout: 5_000 })
      const change = page.locator('[data-testid="git-change-item"][data-change-path="math.js"]')
      await expect(change.getByTitle('Conflict: both sides changed it')).toHaveText('C')
      const name = current.getByText('task/docs')
      expect((await name.boundingBox())!.width).toBeGreaterThan(45)
      await shot(page, 'conflict')

      writeFileSync(join(tree, 'math.js'), 'both\n')
      git(tree, 'add', 'math.js')
      git(tree, '-c', 'core.editor=true', 'rebase', '--continue')
      await expect(current).not.toContainText('rebasing', { timeout: 5_000 })
      worktree('merge', 'docs', '--mode', 'local')
      await expect(current).not.toContainText('↑', { timeout: 5_000 })
    })

    test('a cleanup does not take an unsaved draft away without a word', async ({ page }) => {
      git(tree, 'commit', '-qam', 'docs')
      await picker(page).click()
      await row(page, 'task/docs').click()
      const readme = page.getByRole('treeitem').getByText('README.md', { exact: true })
      await readme.scrollIntoViewIfNeeded()
      await page.waitForTimeout(300) // The list takes no pointer for 150 ms after a scroll.
      await readme.click()
      const text = page.locator('.cm-content')
      await expect(text).toContainText('fixture')
      await text.click()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.type('my draft')
      worktree('merge', 'docs', '--mode', 'local')
      worktree('cleanup', 'docs')

      await expect(page.getByText('This is the main folder')).toBeVisible()
      const offer = page.locator('[data-sonner-toast]').filter({ hasText: 'Your edits of README.md were not saved' })
      await expect(offer).toBeVisible()
      await expect(text).toContainText('fixture')
      await offer.getByRole('button', { name: 'Copy' }).click({ trial: true }) // On top of the other one.
      await shot(page, 'gone')
      await page.reload()
      await offer.getByRole('button', { name: 'Copy' }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('my draft')
      await expect(offer).toHaveCount(0)
      await page.waitForTimeout(1_000) // The storage is written with a delay.
      await page.reload()
      await waitForAppReady(page)
      await page.waitForTimeout(1_500)
      await expect(offer).toHaveCount(0)
      expect(readFileSync(join(project.path, 'README.md'), 'utf-8')).toBe('# fixture\n')
    })
  })
}
