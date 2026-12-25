import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { activityPanel, createFixtureProject, provisionWorkspace, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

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

      // The second tap on a number copies its reference.
      await diff(page).locator('[data-pick-line="40"]').last().click()
      await diff(page).locator('[data-pick-line="40"]').last().click()
      await expect(page.getByTestId('line-comment')).toHaveCount(0)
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

    test('one click shows one commit, and one goes back to all', async ({ page }) => {
      for (const n of [1, 2, 3, 4, 5]) {
        writeFileSync(join(tree, `step-${n}.txt`), `${n}\n`)
        execFileSync('git', ['add', `step-${n}.txt`], { cwd: tree })
        execFileSync('git', ['commit', '-qm', `feat: step ${n} of a change with a name that is too long for the line`], { cwd: tree })
      }
      const shot = async (name: string) => {
        if (!process.env.SHOTS) return
        for (const theme of ['light', 'dark']) {
          await page.evaluate(to => { document.documentElement.dataset.theme = to }, theme)
          await page.waitForTimeout(500) // The colors change slowly.
          await page.screenshot({ path: `${process.env.SHOTS}/${device}-${name}-${theme}.png` })
        }
      }
      await openChat(page, project, session, device)
      await page.getByRole('button', { name: 'Show changes in fix' }).click()
      await expect(rows(page)).toHaveCount(8)
      await shot('1-all')
      await page.getByTestId('commit-list').getByRole('button', { name: 'move' }).click()
      await expect.poll(() => changed(page)).toEqual(['moved.txt'])
      await shot('2-commit')
      await rows(page).first().click()
      await expect(diff(page)).toContainText('line nine')
      await expect(page.getByRole('button', { name: 'Next file' })).toBeDisabled()
      await shot('3-diff')
      if (device === 'phone') await page.goBack()
      await page.getByRole('button', { name: 'Show all' }).click()
      await expect(rows(page)).toHaveCount(8)

      await page.getByTestId('commit-list').getByRole('button', { name: 'move' }).click()
      await expect(rows(page)).toHaveCount(1)
      if (device === 'phone') await page.goBack()
      else await activityPanel(page).getByText(session.name, { exact: true }).first().click()
      await page.getByRole('button', { name: 'Show changes in fix' }).click()
      await expect(rows(page)).toHaveCount(8)
    })

    test('a click before the list of worktrees is there opens the changes when it comes', async ({ page }) => {
      let isHeld = true
      await page.route('**/api/worktrees/*', async (route) => {
        while (isHeld) await new Promise(resolve => setTimeout(resolve, 50))
        await route.continue()
      })
      await openChat(page, project, session, device)
      await page.getByRole('button', { name: 'Show changes in fix' }).click()
      await page.waitForTimeout(500)
      expect(await page.getByText(/^No listed checkout/).count()).toBe(0)
      isHeld = false
      await expect.poll(() => changed(page)).toEqual(['app.txt', 'moved.txt', '图.png'])
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    })

    test('comments on lines go below the draft that is there, as one message', async ({ page }) => {
      await openChat(page, project, session, device)
      const message = page.getByRole('textbox', { name: 'Message' })
      await message.fill('Two things first.')
      await page.getByRole('button', { name: 'Show changes in fix' }).click()
      const number = (line: number) => diff(page).locator(`[data-pick-line="${line}"]`).last()
      const comment = page.getByRole('textbox', { name: 'Comment' })
      const box = page.getByTestId('line-comment')
      const shot = async (name: string) => {
        if (!process.env.SHOTS) return
        if (device === 'desktop') await page.setViewportSize({ width: 1440, height: 900 })
        for (const theme of ['light', 'dark']) {
          await page.evaluate(to => { document.documentElement.dataset.theme = to }, theme)
          await page.waitForTimeout(500) // The colors change slowly.
          await page.screenshot({ path: `${process.env.SHOTS}/${device}-${name}-${theme}.png` })
        }
      }

      await rows(page).first().click()
      await number(39).click()
      await number(40).click()
      await expect(box).toContainText('app.txt:39-40')
      await comment.fill('Why forty?')
      await shot('1-comment')
      await box.getByRole('button', { name: 'Add' }).click()
      await expect(box).toContainText('1 in the draft')

      await page.getByRole('button', { name: 'Next file' }).click()
      await number(9).click()
      await comment.fill('Use a digit.')
      if (device === 'desktop') await comment.press('Enter')
      else await box.getByRole('button', { name: 'Add' }).click()
      await expect(box).toContainText('2 in the draft')
      await shot('2-added')

      await box.getByRole('button', { name: 'Open chat' }).click()
      await expect(message).toHaveValue('Two things first.\n\napp.txt:39-40\n> line 39\n> line forty\nWhy forty?\n\nmoved.txt:9\n> line nine\nUse a digit.')
      if (device === 'desktop') await expect(message).toBeFocused()
      await shot('3-draft')
    })

    if (device === 'desktop') {
      test('from the terminal the comments go into the input box of the agent, unless it has other text', async ({ page }) => {
        await openChat(page, project, session, device)
        await page.getByRole('button', { name: 'Show changes in fix' }).click()
        await page.getByRole('button', { name: 'Show terminal' }).click()
        await expect.poll(() => session.clients()).toBe(1)
        await rows(page).first().click()
        await diff(page).locator('[data-pick-line="40"]').last().click()
        const box = page.getByTestId('line-comment')
        await box.getByRole('textbox', { name: 'Comment' }).fill('Use a digit.')
        await box.getByRole('button', { name: 'Add' }).click()
        await box.getByRole('button', { name: 'Open terminal' }).click()
        await expect.poll(() => session.screen()).toContain('Use a digit.')
        expect(session.screen()).toContain('app.txt:40')
        await expect(page.locator('.xterm-helper-textarea')).toBeFocused()

        await rows(page).nth(1).click()
        await diff(page).locator('[data-pick-line="9"]').last().click()
        await box.getByRole('textbox', { name: 'Comment' }).fill('Here too.')
        await box.getByRole('button', { name: 'Add' }).click()
        await expect(box).toContainText('1 in the draft')
        await box.getByRole('button', { name: 'Open terminal' }).click()
        await expect(page.getByText(/^The comments stay in the draft in Chat/)).toBeVisible()
        await page.getByRole('button', { name: 'Show chat', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('moved.txt:9\n> line nine\nHere too.')
      })

      test('the comments for an agent that ends before the send can be copied', async ({ page }) => {
        await page.goto('/')
        await waitForAppReady(page)
        await selectProject(page, project.name)
        await activityPanel(page).getByText(session.name, { exact: true }).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Show changes' }).click()
        await rows(page).first().click()
        await diff(page).locator('[data-pick-line="40"]').last().click()
        await page.getByRole('textbox', { name: 'Comment' }).fill('Use a digit.')
        await page.getByTestId('line-comment').getByRole('button', { name: 'Add' }).click()
        session.dispose()
        await expect(page.getByText('Its draft was not sent')).toBeVisible({ timeout: 45_000 })
      })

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

      test('a drag over lines of a diff copies the code, and a click on a number still opens the box', async ({ page, context }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        writeFileSync(join(tree, 'app.txt'), lines(60).replace('line 10\n', 'line ten\n').replace('line 40\n', 'line forty\n\n\n'))
        await openChat(page, project, session, device)
        await page.getByRole('button', { name: 'Show changes in fix' }).click()
        await rows(page).first().click()
        const copied = async (from: string, to: string) => {
          const place = async (text: string) => (await diff(page).getByText(text, { exact: true }).last().boundingBox())!
          const [start, end] = [await place(from), await place(to)]
          await page.mouse.move(start.x + 1, start.y + 8)
          await page.mouse.down()
          await page.mouse.move(end.x + 200, end.y + 8, { steps: 8 })
          await page.mouse.up()
          await page.keyboard.press('ControlOrMeta+c')
          return page.evaluate(() => navigator.clipboard.readText())
        }
        await expect(diff(page)).toContainText('line forty')
        expect((await copied('line forty', 'line 41')).trimEnd()).toBe('line forty\n\n\nline 41')
        // Over the header of the next change.
        expect((await copied('line 13', 'line 37')).trimEnd()).toBe('line 13\nline 37')
        // These go when the trial of line comments goes.
        await expect(page.getByTestId('line-comment')).toHaveCount(0)
        await diff(page).locator('[data-pick-line="41"]').last().click()
        await expect(page.getByTestId('line-comment')).toContainText('app.txt:41')
        await diff(page).locator('[data-pick-line="43"]').last().click({ modifiers: ['Shift'] })
        await expect(page.getByTestId('line-comment')).toContainText('app.txt:41-43')
        expect(await page.evaluate(() => getSelection()!.toString())).toBe('')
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
