import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { FakeSession, type Provider } from './helpers/chat'
import { activityPanel, createFixtureProject, sectionHeader, selectProject, waitForAppReady, type FixtureProject } from './helpers/workspace'

// The content of a chat: edits, long prompts, copy, file paths and what a log says of a
// turn. Each flow runs for both providers and both sizes.

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 } },
} as const
type Device = keyof typeof DEVICES

const scroller = (page: Page) => page.getByTestId('chat-scroller')
const button = (page: Page, name: string | RegExp) => scroller(page).getByRole('button', { name })
const topOf = async (locator: Locator) => (await locator.boundingBox())!.y

/** The message is over the list on a phone, and stays while the pointer is on it. */
async function saysMissing(page: Page, name: string): Promise<void> {
  const message = page.getByText(`File not found: ${name}`)
  await expect(message).toBeVisible()
  await page.mouse.move(0, page.viewportSize()!.height - 1)
  await expect(message).toBeHidden({ timeout: 10_000 })
}

async function openChat(page: Page, project: FixtureProject, session: FakeSession, device: Device): Promise<void> {
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  await expect(sectionHeader(page, 'Sessions')).toBeVisible()
  await (device === 'phone' ? page : activityPanel(page)).getByText(session.name, { exact: true }).first().click()
  if (device === 'desktop') await page.getByRole('button', { name: 'Show chat', exact: true }).click()
  await expect(scroller(page)).toBeVisible()
}

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

for (const device of Object.keys(DEVICES) as Device[]) {
  for (const provider of ['claude', 'codex'] as Provider[]) {
    test.describe(`${device}, ${provider}`, () => {
      test.use({ ...DEVICES[device], permissions: ['clipboard-read', 'clipboard-write'] })
      let project: FixtureProject
      let session: FakeSession

      test.beforeEach(async ({ request }) => {
        project = await createFixtureProject(request)
        session = new FakeSession(project, provider)
      })
      test.afterEach(async () => {
        try { session?.dispose() } finally { await project.dispose() }
      })

      test('shows an edit as a diff, with the file name and the counts in its row', async ({ page }) => {
        const path = '/repo/packages/a-long-folder-name/src/providers/parser.ts'
        session.write('user', 'Fix the parser.')
        session.write('edit', path, 'const a = ""', 'const a = 0')
        session.write('run', 'npm test', `${'ok\n'.repeat(5000)}LAST LINE`, true)
        session.write('turnEnd', 134_000)
        await openChat(page, project, session, device)

        await expect(scroller(page).getByText(/^Worked for 2m 14s · \d\d:\d\d$/)).toBeVisible()
        await button(page, 'Made 1 edit, ran 1 command').click()
        const row = button(page, /^Edit/)
        await expect(row).toContainText('+1 −1')
        const name = (await row.getByText('parser.ts', { exact: true }).boundingBox())!
        expect(name.x + name.width).toBeLessThan((await row.boundingBox())!.x + (await row.boundingBox())!.width)

        const before = await topOf(row)
        await row.click()
        expect(Math.abs(await topOf(row) - before)).toBeLessThanOrEqual(1)
        const line = (kind: string) => scroller(page).locator(`[data-line=${kind}]`)
        await expect(line('added')).toHaveText('+const a = 0')
        await expect(line('removed')).toHaveText('-const a = ""')
        const color = (kind: string) => line(kind).locator('i').evaluate(el => getComputedStyle(el).color)
        expect(await color('added')).not.toBe(await color('removed'))

        // The end of a long output, where the error is.
        await button(page, /npm test/).click()
        await expect(scroller(page).getByLabel('Result', { exact: true })).toContainText('LAST LINE')
        const output = scroller(page).getByLabel('Result', { exact: true })
        await expect(output).toContainText('characters not shown')
        const height = (await output.boundingBox())!.height
        await output.getByRole('button', { name: 'Show all' }).click()
        await expect(output).not.toContainText('characters not shown')
        expect((await output.textContent())!.match(/ok/g)).toHaveLength(5000)
        expect((await output.boundingBox())!.height).toBe(height)
        if (provider === 'codex') await expect(scroller(page).getByText('exit 1 · 1.0 s')).toBeVisible()
      })

      for (const [name, text] of [['one long line', `START ${'word '.repeat(600)}END`], ['many lines', `START\n${'line\n'.repeat(80)}END`]] as const) {
        test(`folds a prompt of ${name}, and opens it in place`, async ({ page }) => {
          session.write('user', text)
          session.write('assistant', 'Done.')
          await openChat(page, project, session, device)
          const bubble = scroller(page).locator('.chat-bubble')
          const folded = (await bubble.boundingBox())!
          expect(folded.height).toBeLessThan(220)
          await button(page, 'Show all').click()
          const open = (await bubble.boundingBox())!
          expect(open.height).toBeGreaterThan(folded.height * 2)
          expect(Math.abs(open.y - folded.y)).toBeLessThanOrEqual(1)
          await button(page, 'Show less').click()
          expect((await bubble.boundingBox())!.height).toBe(folded.height)
        })
      }

      test('wraps a long line of a code block in place, and offers it only there', async ({ page }) => {
        session.write('assistant', `Above.\n\n\`\`\`\n${'word '.repeat(80)}\n\`\`\`\n\n\`\`\`\nshort\n\`\`\``)
        await openChat(page, project, session, device)
        const wrap = button(page, 'Wrap lines')
        await expect(wrap).toHaveCount(1)
        const block = scroller(page).locator('.chat-code').first()
        const before = (await block.boundingBox())!
        await block.hover()
        await wrap.click()
        expect(await block.locator('pre').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
        const after = (await block.boundingBox())!
        expect(after.height).toBeGreaterThan(before.height)
        expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
        await wrap.click()
        expect((await block.boundingBox())!.height).toBe(before.height)
      })

      test('a picture that the agent read is small in its row, and large after a click', async ({ page }) => {
        const path = join(project.path, 'shot.png')
        writeFileSync(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
        session.write('look', path)
        session.write('assistant', 'A red dot.')
        await openChat(page, project, session, device)
        await button(page, /^Looked up 1 item/).click()
        const image = scroller(page).getByRole('img', { name: 'Image 1' })
        await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1)
        expect((await image.boundingBox())!.height).toBeLessThan(120)
        await expect(scroller(page).getByLabel('Result', { exact: true })).toHaveCount(0)
        await image.click()
        await expect(page.getByRole('dialog')).toBeVisible()
      })

      test('a long prompt that fits has no button to show all', async ({ page }) => {
        session.write('user', 'word '.repeat(130).trim()) // 650 characters: 7 rows in a wide chat, about 16 on a phone.
        session.write('assistant', 'Done.')
        await openChat(page, project, session, device)
        await expect(scroller(page).locator('.chat-bubble')).toBeVisible()
        await expect(button(page, 'Show all')).toHaveCount(device === 'phone' ? 1 : 0)
      })

      test('names the file of a single edit in its closed row', async ({ page }) => {
        session.write('edit', '/repo/packages/a-long-folder-name/src/providers/parser.ts', 'a', 'b')
        session.write('assistant', 'Fixed.')
        await openChat(page, project, session, device)
        const row = button(page, /^Made 1 edit/)
        const box = (await row.boundingBox())!
        for (const text of ['parser.ts', '+1', '−1']) {
          const part = (await row.getByText(text, { exact: true }).boundingBox())!
          expect(part.x + part.width).toBeLessThanOrEqual(box.x + box.width)
        }
      })

      test('a table breaks at words only, and scrolls when it is wider than the chat', async ({ page }) => {
        const row = (cells: string[]) => `| ${cells.join(' | ')} |`
        const names = ['Module', 'Function', 'Seeds', 'Passrate', 'Milliseconds', 'Notes', 'Nextaction']
        session.write('assistant', [row(names), row(names.map(() => '---')), row(['statistics', 'median', '5', '100%', '0.61', 'It sorts a copy of the input, so the list of the caller is never changed by it.', 'Benchmark'])].join('\n'))
        await openChat(page, project, session, device)
        const table = scroller(page).locator('table')
        const heights = await table.locator('th').evaluateAll(cells => cells.map(cell => cell.getClientRects()[0]!.height))
        expect(Math.max(...heights)).toBeLessThan(40)
        // A column of text that is as narrow as its longest word makes a row of ten lines.
        expect((await table.locator('td').first().boundingBox())!.height).toBeLessThan(170)
        const box = scroller(page).locator('.table-scroll')
        expect(await box.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(device === 'phone')
        expect(await scroller(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      })

      test('two columns of text fit', async ({ page }) => {
        session.write('assistant', '| What | Why |\n|---|---|\n| The list is sorted as a copy of the input | The caller keeps its own list as it was before |')
        await openChat(page, project, session, device)
        expect(await scroller(page).locator('.table-scroll').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      })

      test('a task has its box in the place of the bullet', async ({ page }) => {
        session.write('assistant', '- plain\n- [x] done\n- [ ] open')
        await openChat(page, project, session, device)
        const items = scroller(page).locator('li')
        expect(await items.evaluateAll(all => all.map(li => getComputedStyle(li).listStyleType))).toEqual(['disc', 'none', 'none'])
        const text = (await items.nth(0).boundingBox())!.x
        expect((await items.nth(1).locator('input').boundingBox())!.x).toBeLessThan(text)
      })

      test('the copy button of a message covers no text and moves nothing', async ({ page }) => {
        // Of several lengths, so that a last line is full at each width.
        for (let n = 40; n < 70; n++) session.write('assistant', `${n} ${'iiii '.repeat(n)}`)
        await openChat(page, project, session, device)
        const list = scroller(page).locator('.chat-column')
        const overlaps = await list.evaluate(el => [...el.querySelectorAll('.chat-block')].map((block) => {
          const text = document.createRange()
          text.selectNodeContents(block.querySelector('p')!)
          const line = [...text.getClientRects()].at(-1)!
          return line.bottom - block.querySelector('.chat-copy svg')!.getBoundingClientRect().top
        }))
        expect(overlaps.length).toBeGreaterThan(20)
        expect(Math.max(...overlaps)).toBeLessThanOrEqual(1)
        const height = () => list.evaluate(el => el.getBoundingClientRect().height)
        const withButton = await height()
        await page.addStyleTag({ content: '.chat-block > .chat-copy { display: none !important } .chat-block[data-copyable] { padding-bottom: 0 !important; margin-bottom: 0 !important }' })
        expect(await height()).toBe(withButton)
      })

      test('a file at the end of a full last line opens, and is not copied', async ({ page }) => {
        // Of many lengths: at one of them the name ends at the right edge.
        for (let n = 40; n < 150; n += 2) session.write('assistant', `\`src/${'x'.repeat(n)}.ts\``)
        await openChat(page, project, session, device)
        // The last lines whose end is above the button.
        const taken = await scroller(page).evaluate(el => [...el.querySelectorAll('.chat-block')].flatMap((block) => {
          block.scrollIntoView({ block: 'center' })
          const link = block.querySelector('[data-path]')!
          const text = [...link.getClientRects()].at(-1)!
          const button = block.querySelector('.chat-copy')!.getBoundingClientRect()
          if (text.right < button.left + 4) return []
          const hit = document.elementFromPoint(Math.min(text.right, button.right) - 3, text.bottom - 3)
          return [hit?.closest('[data-path]') === link]
        }))
        expect(taken.length).toBeGreaterThan(0)
        expect(taken).not.toContain(false)
      })

      test('copies a message and a code block', async ({ page }) => {
        const text = 'Run **this**:\n\n```sh\nnpm test -- --run\n```\n\nThen look.'
        session.write('assistant', text)
        session.write('assistant', 'Next.')
        await openChat(page, project, session, device)
        const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
        const block = scroller(page).locator('.chat-block').first()
        const height = (await block.boundingBox())!.height
        const copyCode = block.getByRole('button', { name: 'Copy code' })
        if (device === 'phone') await expect(copyCode).toHaveCSS('opacity', '1')
        else {
          await page.mouse.move(0, 0)
          await expect(copyCode).toHaveCSS('opacity', '0')
          await copyCode.focus()
          await page.keyboard.press('Shift+Tab')
          await page.keyboard.press('Tab')
          await expect(copyCode).toHaveCSS('opacity', '1')
          await copyCode.blur()
          await expect(copyCode).toHaveCSS('opacity', '0')
          await copyCode.hover()
          await expect(copyCode).toHaveCSS('opacity', '1')
        }
        await copyCode.click()
        await expect.poll(clipboard).toBe('npm test -- --run')
        await block.getByRole('button', { name: 'Copy message' }).click()
        await expect.poll(clipboard).toBe(text)
        expect((await block.boundingBox())!.height).toBe(height)
      })

      test('opens a file from the folder where the agent worked', async ({ page }) => {
        const write = (path: string, text: string) => {
          mkdirSync(join(project.path, path, '..'), { recursive: true })
          writeFileSync(join(project.path, path), `${text}\n`)
        }
        write('docs/review/todo.md', 'of the review')
        write('todo.md', 'of the root')
        session.write('workIn', join(project.path, 'docs/review'), 'I wrote `todo.md:1`, not `none.md`.')
        session.write('workIn', project.path, 'Back in the root.')
        const opened = (text: string) => expect(page.locator('.markdown-preview:not(.chat-markdown)').getByText(text)).toBeVisible()
        await openChat(page, project, session, device)
        await button(page, 'none.md').click()
        await saysMissing(page, 'none.md')
        await button(page, 'todo.md:1').click()
        await opened('of the review')
      })

      test('opens a file from a parent of that folder', async ({ page }) => {
        mkdirSync(join(project.path, 'docs/review'), { recursive: true })
        writeFileSync(join(project.path, 'docs/plan.ts'), 'export const plan = "of the parent"\n')
        writeFileSync(join(project.path, 'plan.ts'), 'export const plan = "of the root"\n')
        session.write('workIn', join(project.path, 'docs/review'), 'See `plan.ts`.')
        await openChat(page, project, session, device)
        await button(page, 'plan.ts').click()
        await expect(page.locator('.cm-content').getByText('of the parent')).toBeVisible()
      })

      test('opens the closest of several files of that name, and names it', async ({ page }) => {
        for (const folder of ['a/x', 'b/x']) {
          mkdirSync(join(project.path, folder), { recursive: true })
          writeFileSync(join(project.path, folder, 'far.ts'), `export const at = "${folder}"\n`)
        }
        mkdirSync(join(project.path, 'b/y'), { recursive: true })
        session.write('workIn', join(project.path, 'b/y'), 'See `far.ts`.')
        await openChat(page, project, session, device)
        await button(page, 'far.ts').click()
        await expect(page.getByText('Opened b/x/far.ts. The agent can mean another far.ts.')).toBeVisible()
        await expect(page.locator('.cm-content').getByText('"b/x"')).toBeVisible()
      })

      test('opens a file that the agent names, and says when it is missing', async ({ page }) => {
        mkdirSync(join(project.path, 'src'))
        writeFileSync(join(project.path, 'src', 'named.ts'), 'export const named = "in the editor"\n')
        session.write('assistant', 'I changed `src/named.ts:1`, not `../outside.ts`. See [the notes](src/gone.md).')
        await openChat(page, project, session, device)
        await expect(button(page, '../outside.ts')).toHaveCount(0)
        await button(page, 'the notes').click()
        await saysMissing(page, 'src/gone.md')
        await expect(scroller(page)).toBeVisible()
        await button(page, 'src/named.ts:1').click()
        await expect(page.locator('.cm-content').getByText('in the editor')).toBeVisible()
      })
    })
  }
}
