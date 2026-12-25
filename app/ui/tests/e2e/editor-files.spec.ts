import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { explorerRow, groupTab, openPinnedFile, provisionWorkspace, selectProject, sidebar, type FixtureProject } from './helpers/workspace'

const LINES = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

let project: FixtureProject
test.beforeEach(async ({ page, request }) => {
  project = await provisionWorkspace(page, request, {
    files: { 'one.txt': 'one\n', 'two.txt': 'two\n', 'long.txt': LINES, 'src/deep/a.ts': 'a\n', 'src/b.ts': 'b\n', 'main.go': 'func main() {\n\trun()\n}\n' },
  })
})
test.afterEach(async () => { await project.dispose() })

const text = (page: Page) => page.locator('.cm-content')
const disk = (path: string) => readFileSync(join(project.path, path), 'utf8')
const typeAtStart = async (page: Page, words: string) => {
  await expect(text(page)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.type(words)
}

test('the text of one window stays after a save in the other one and a reload', async ({ page, context }) => {
  await openPinnedFile(page, 'one.txt')
  const other = await context.newPage()
  await other.goto('/')
  await selectProject(other, project.name)
  await openPinnedFile(other, 'one.txt')
  await typeAtStart(page, 'mine ')
  await page.waitForTimeout(700) // The draft is stored after 500 ms.
  await typeAtStart(other, 'other ')
  await other.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => disk('one.txt')).toBe('other one\n')
  await expect(page.getByText('File changed on disk')).toBeVisible()
  await other.close()
  await page.reload()
  await expect(text(page)).toContainText('mine one')
  await expect(page.getByText('File changed on disk')).toBeVisible()
})

test('undo works after a visit to another tab', async ({ page }) => {
  await openPinnedFile(page, 'one.txt')
  await typeAtStart(page, 'new ')
  await openPinnedFile(page, 'two.txt')
  await expect(text(page)).toContainText('two')
  await groupTab(page, 'one.txt').click()
  await expect(text(page)).toContainText('new one')
  await expect(text(page)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(text(page)).not.toContainText('new')
})

test('lines that an agent adds above do not move the text', async ({ page }) => {
  await openPinnedFile(page, 'long.txt')
  const top = () => page.locator('.cm-scroller').evaluate(el => {
    const { top } = el.getBoundingClientRect()
    return [...el.querySelectorAll('.cm-line')].find(line => line.getBoundingClientRect().top >= top - 2)?.textContent
  })
  await page.locator('.cm-scroller').evaluate(el => { el.scrollTop = 2000 })
  await page.waitForTimeout(300)
  const before = await top()
  writeFileSync(join(project.path, 'long.txt'), 'new\n'.repeat(5) + LINES)
  const number = Number(before!.slice('line '.length))
  await expect(page.locator('.cm-lineNumbers')).toContainText(String(number + 5 + 20)) // 20 lines below the first.
  expect(await top()).toBe(before)
})

test('Tab indents as the file does', async ({ page }) => {
  await openPinnedFile(page, 'main.go')
  await expect(text(page)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Tab')
  await page.keyboard.type('x')
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => disk('main.go')).toBe('func main() {\n\trun()\n}\n\tx')
})

test('the explorer works with the keyboard alone', async ({ page }) => {
  await explorerRow(page, 'one.txt').click()
  await page.keyboard.press('s')
  await page.keyboard.press('ArrowRight')
  await expect(explorerRow(page, 'b.ts')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(explorerRow(page, 'a.ts')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('F2')
  await expect(sidebar(page).locator('[role="treeitem"] input')).toBeFocused()
  await page.keyboard.type('c')
  await page.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(project.path, 'src/deep/c.ts'))).toBe(true)
  await explorerRow(page, 'two.txt').click()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('dialog')).toContainText('Delete "two.txt"?')
  await page.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(project.path, 'two.txt'))).toBe(false)
})

test('a drop beside a file of the root moves to the root', async ({ page }) => {
  await explorerRow(page, 'src').click()
  await explorerRow(page, 'b.ts').dragTo(explorerRow(page, 'one.txt'))
  await expect.poll(() => existsSync(join(project.path, 'b.ts'))).toBe(true)
})

test('a deleted file with unsaved text says so, and a save from the explorer creates it again', async ({ page }) => {
  await openPinnedFile(page, 'one.txt')
  await typeAtStart(page, 'kept ')
  await page.evaluate(name => fetch(`/api/files/${name}/delete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'one.txt' }) }), project.name)
  await expect(page.getByText('deleted or moved on disk')).toBeVisible()
  await explorerRow(page, 'src').click()
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => existsSync(join(project.path, 'one.txt')) && disk('one.txt')).toBe('kept one\n')
})

test('a file that loads late does not take the keyboard from the next place', async ({ page }) => {
  await openPinnedFile(page, 'one.txt')
  let release = () => {}
  await page.route('**/content?path=two.txt', async route => {
    await new Promise<void>(resolve => { release = resolve })
    await route.continue()
  })
  await explorerRow(page, 'two.txt').dblclick()
  await expect(groupTab(page, 'two.txt')).toBeVisible()
  await page.keyboard.press('Meta+p')
  const search = page.locator('input[placeholder="Search files..."]')
  await expect(search).toBeFocused()
  release()
  await expect(text(page)).toContainText('two')
  await page.keyboard.type('main')
  await expect(search).toHaveValue('main')
  await expect(text(page)).toHaveText('two')
})

test('Delete takes the highlighted files, and undo leaves the work of an agent', async ({ page }) => {
  await openPinnedFile(page, 'one.txt')
  await typeAtStart(page, 'mine ')
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => disk('one.txt')).toBe('mine one\n')
  await openPinnedFile(page, 'two.txt')
  writeFileSync(join(project.path, 'one.txt'), 'mine one\nagent\n')
  await groupTab(page, 'one.txt').click()
  await expect(text(page)).toContainText('agent')
  await expect(text(page)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(text(page)).toHaveText('oneagent')

  await explorerRow(page, 'long.txt').click()
  await explorerRow(page, 'main.go').click({ modifiers: ['ControlOrMeta'] })
  await explorerRow(page, 'two.txt').click({ modifiers: ['ControlOrMeta'] })
  await explorerRow(page, 'two.txt').click({ modifiers: ['ControlOrMeta'] })
  await page.keyboard.press('Delete')
  await expect(page.getByRole('dialog')).toContainText('Delete 2 items?')
  await expect(page.getByRole('dialog')).toContainText('long.txt, main.go.')
})
