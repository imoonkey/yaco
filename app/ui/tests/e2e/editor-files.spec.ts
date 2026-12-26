import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from './helpers/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { explorerRow, groupTab, openPinnedFile, provisionWorkspace, seedSession, selectProject, sidebar, type FixtureProject } from './helpers/workspace'

const LINES = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

test.skip(!ephemeralYacoHome(), 'needs the isolated server: a delete goes to the trash of its HOME')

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

test('Delete takes the highlighted files, Undo brings them back, and undo in the editor leaves the work of an agent', async ({ page }) => {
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
  await expect(page.getByText('Moved 2 items to the trash')).toBeVisible()
  expect(['long.txt', 'main.go', 'two.txt'].map(path => existsSync(join(project.path, path)))).toEqual([false, false, true])
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(explorerRow(page, 'main.go')).toBeVisible()
  expect(disk('long.txt')).toBe(LINES)
})

for (const [device, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
  test(`Undo stays in its place when agents need the user (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const row = page.getByText('long.txt', { exact: true }).first()
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const undo = page.getByRole('button', { name: 'Undo' })
    await undo.click({ trial: true })
    const before = await undo.boundingBox()
    for (const n of [1, 2, 3, 4]) {
      const handle = `asks-${n}-${project.name}`
      seedSession({
        handle, sessionPath: project.path, status: 'blocked', blockReason: 'question', statusEnteredAt: new Date().toISOString(),
        spawnedBy: 'user:web', notice: 'Plain or bold?', pid: process.pid,
      })
      await expect(page.locator('[data-sonner-toast]', { hasText: handle })).toBeVisible()
    }
    await page.screenshot({ path: test.info().outputPath('undo.png') })
    expect(await undo.boundingBox()).toEqual(before)
    await undo.click()
    // Changes has a row of the deleted file too, so the disk tells it.
    await expect.poll(() => existsSync(join(project.path, 'long.txt'))).toBe(true)
    expect(disk('long.txt')).toBe(LINES)
  })
}

test('a delete of a folder keeps the tab of an unsaved text, and Undo keeps that text without a conflict', async ({ page }) => {
  await explorerRow(page, 'src').click()
  await openPinnedFile(page, 'b.ts')
  await typeAtStart(page, 'mine ')
  await explorerRow(page, 'src').click()
  await page.keyboard.press('Delete')
  await expect(page.getByText('deleted or moved on disk')).toBeVisible()
  await expect(text(page)).toContainText('mine b')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('deleted or moved on disk')).toBeHidden()
  await expect(text(page)).toContainText('mine b')
  await expect(page.getByText('File changed on disk')).toBeHidden()
  expect(disk('src/b.ts')).toBe('b\n')
  expect(existsSync(join(project.path, 'src/deep/a.ts'))).toBe(true)
})

test('Undo leaves a new file in the old place', async ({ page }) => {
  await explorerRow(page, 'two.txt').click()
  await page.keyboard.press('Delete')
  await expect(page.getByText('Moved “two.txt” to the trash')).toBeVisible()
  writeFileSync(join(project.path, 'two.txt'), 'agent\n')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('a new one has its place')).toBeVisible()
  expect(disk('two.txt')).toBe('agent\n')
})

test('without a trash Delete asks, and says that it cannot be undone', async ({ page }) => {
  await page.route('**/delete', async route => {
    const { path, forever } = route.request().postDataJSON()
    expect(path).toBe('src')
    if (forever === 'entry of src') {
      rmSync(join(project.path, 'src'), { recursive: true })
      await route.fulfill({ json: {} })
    } else {
      await route.fulfill({ status: 409, json: { error: 'it cannot go to the trash', noTrash: true, folder: true, entry: 'entry of src' } })
    }
  })
  await explorerRow(page, 'src').click()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('dialog')).toContainText('Delete the folder “src” with all in it?')
  await expect(page.getByRole('dialog')).toContainText('this cannot be undone')
  await page.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(project.path, 'src'))).toBe(false)
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden()
})
