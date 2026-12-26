import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'
import { groupBgSel, paneDragDrop, tabSel } from './helpers/dnd'
import { DEVICES, FakeSession, openChat, type Device } from './helpers/chat'
import { activityPanel, createFixtureProject, groupTab, openFileViaSearch, provisionWorkspace, selectProject, waitForAppReady, type FixtureProject, terminalText } from './helpers/workspace'

// A document of an agent, from the chat to a comment under one of its paragraphs.

test.describe.configure({ mode: 'parallel' })
test.skip(!ephemeralYacoHome(), 'needs the isolated server: it writes provider logs')

const LINES = Array.from({ length: 80 }, (_, i) => `const v${i + 1} = ${i + 1}`).join('\n') + '\n'
const TABLE = '| # | Problem | Evidence | After | Owner | Risk |\n|---|---|---|---|---|---|\n'
  + '| 1 | A notice was a card over the diff bar and the prompt arrows | a control lay under it 102 times in 38 pictures | one line in the title of the pane | w-qs100-phone-hour | 低风险，可以回退 |'
const DIAGRAM = '```mermaid\nflowchart LR\n  A[Agent writes the file] --> B[Server watches the folder] --> C[Event to the page] --> D[Page loads the text] --> E[Reader sees it]\n```'
const part = (n: number) => `## ${n}. 设计 & review\n\nPart ${n} starts here. ${'It explains the reason in detail. '.repeat(8)}\n\n### Findings\n\n- one of ${n}\n- two of ${n}`
const DOC = ['# Report', TABLE, DIAGRAM,
  'See [the plan](plan.md#7-设计--review), [line 40](../src/cart.ts#L40), [line 60](near.ts:60).',
  ...Array.from({ length: 12 }, (_, i) => part(i + 1))].join('\n\n') + '\n'
const LINE = DOC.split('\n').findIndex(line => line.startsWith('Part 5')) + 1
const FILES = { 'docs/report.md': DOC, 'docs/plan.md': DOC, 'docs/near.ts': LINES.replaceAll('const v', 'const near'), 'src/cart.ts': LINES, 'lib/deep/far.ts': LINES.replaceAll('const v', 'const far') }

const preview = (page: Page) => page.locator('.markdown-preview:not(.chat-markdown)')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
/** Where a text is, below the top of the preview. */
const below = async (page: Page, text: Locator) => (await text.boundingBox())!.y - (await preview(page).boundingBox())!.y

for (const device of Object.keys(DEVICES) as Device[]) {
  test.describe(device, () => {
    test.use({ ...DEVICES[device], permissions: ['clipboard-read', 'clipboard-write'] })
    const press = (target: Locator) => (device === 'phone' ? target.tap() : target.click())
    let project: FixtureProject
    let file: string

    test.beforeEach(async ({ request }) => {
      project = await createFixtureProject(request, { files: FILES })
      file = join(project.path, 'docs/report.md')
    })
    test.afterEach(async () => { await project.dispose() })

    async function read(page: Page): Promise<void> {
      await page.goto('/')
      await waitForAppReady(page)
      await selectProject(page, project.name)
      await openFileViaSearch(page, 'docs/report.md')
      await press(button(page, 'Preview'))
      await expect(preview(page).locator('.mermaid svg')).toBeVisible()
    }

    test('a document from the chat opens as a page, a line of it at that line', async ({ page }) => {
      const session = new FakeSession(project, 'claude')
      session.cwd = project.path
      try {
        session.write('assistant', `Read \`docs/report.md\` and \`docs/plan.md:${LINE}\`.`)
        await openChat(page, project, session, device)
        await press(page.getByText(`docs/plan.md:${LINE}`, { exact: true }))
        await expect.poll(async () => Math.abs(await below(page, preview(page).getByText('Part 5 starts here')))).toBeLessThan(30)
        await (device === 'phone' ? page.goBack() : page.getByText(session.name, { exact: true }).first().click())
        await press(page.getByText('docs/report.md', { exact: true }))
        await expect(preview(page).getByRole('heading', { name: 'Report' })).toBeInViewport()
      } finally { session.dispose() }
    })

    test('the text that the user reads stays in place while an agent writes', async ({ page }) => {
      await read(page)
      const text = preview(page).getByText('Part 7 starts here')
      await text.evaluate(el => el.scrollIntoView())
      await page.waitForTimeout(500)
      await text.evaluate(el => getSelection()!.selectAllChildren(el))
      const before = await below(page, text)
      const add = async (mark: string) => {
        writeFileSync(file, readFileSync(file, 'utf8').replace('# Report\n', `# Report\n\n${`${mark} above.\n\n`.repeat(6)}`))
        appendFileSync(file, `\n${mark} below.\n`)
        await expect(preview(page).getByText(`${mark} below.`)).toBeAttached()
        await page.waitForTimeout(500)
      }
      await add('First')
      expect(Math.abs(await below(page, text) - before)).toBeLessThan(2)
      await add('Second')
      expect(Math.abs(await below(page, text) - before)).toBeLessThan(2)
      expect(await page.evaluate(() => getSelection()!.toString())).toContain('Part 7 starts here')
    })

    test('a link goes to its heading or line', async ({ page }) => {
      await read(page)
      const activeLine = page.locator('.cm-activeLine')
      const back = async () => {
        await (device === 'phone' ? page.getByTestId('mobile-editor-tab').filter({ hasText: 'report.md' }) : groupTab(page, 'docs/report.md')).click()
        await expect(preview(page).getByRole('link', { name: 'line 40' })).toBeVisible()
      }
      await press(preview(page).getByRole('link', { name: 'line 40' }))
      await expect(activeLine).toHaveText('const v40 = 40')
      await back()
      await press(preview(page).getByRole('link', { name: 'line 60' }))
      await expect(activeLine).toHaveText('const near60 = 60')
      await back()
      await press(preview(page).getByRole('link', { name: 'the plan' }))
      await expect(preview(page).getByRole('link', { name: 'line 40' })).not.toBeInViewport()
      await expect.poll(async () => Math.abs(await below(page, preview(page).getByRole('heading', { name: '7. 设计 & review' })))).toBeLessThan(40)
    })

    test('a file in backticks opens as in the chat', async ({ page }) => {
      writeFileSync(file, `${DOC}\nIn \`src/cart.ts:40\`, \`near.ts:60\`, \`far.ts:20\`, \`src/gone.ts:3\`, \`../../out.ts:1\`, \`npm run x\`.\n`)
      await read(page)
      const link = (name: string) => preview(page).getByRole('button', { name, exact: true })
      const activeLine = page.locator('.cm-activeLine')
      await expect(link('src/gone.ts:3')).toBeVisible()
      await expect(link('../../out.ts:1')).toHaveCount(0)
      await expect(link('npm run x')).toHaveCount(0)
      await press(link('src/gone.ts:3'))
      await expect(page.getByText('File not found: src/gone.ts')).toBeVisible()
      for (const [name, text] of [['src/cart.ts:40', 'const v40 = 40'], ['near.ts:60', 'const near60 = 60'], ['far.ts:20', 'const far20 = 20']] as const) {
        await press(link(name))
        await expect(activeLine).toHaveText(text)
        await (device === 'phone' ? page.getByTestId('mobile-editor-tab').filter({ hasText: 'report.md' }) : groupTab(page, 'docs/report.md')).click()
      }
    })

    test('the contents list goes to a heading', async ({ page }) => {
      await read(page)
      await press(button(page, 'Contents'))
      await press(page.getByRole('menuitem', { name: '9. 设计 & review' }))
      const heading = preview(page).getByRole('heading', { name: '9. 设计 & review' })
      await expect.poll(async () => Math.abs(await below(page, heading))).toBeLessThan(40)
    })

    test('a comment goes under its paragraph and is saved', async ({ page }) => {
      await read(page)
      const paragraph = preview(page).getByText('Part 3 starts here')
      const open = async () => {
        await paragraph.scrollIntoViewIfNeeded()
        await (device === 'phone' ? paragraph.tap() : paragraph.hover())
        await press(button(page, 'Comment'))
      }
      await open()
      const line = Number(await paragraph.locator('xpath=ancestor::*[@data-source-line-start]').getAttribute('data-source-line-start'))
      await press(button(page, 'Copy'))
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`docs/report.md:${line}\n${DOC.split('\n')[line - 1]}`)

      const box = page.getByRole('textbox', { name: 'Comment' })
      await box.fill('为什么？\nSay more.')
      // The agent writes above while the user types.
      writeFileSync(file, DOC.replace('# Report\n', '# Report\n\nNew status.\n'))
      await expect(preview(page).getByText('New status.')).toBeAttached()
      await expect(box).toBeFocused()
      await press(button(page, 'Save comment'))
      await expect(box).toBeHidden()
      await expect.poll(() => readFileSync(file, 'utf8')).toContain(`${DOC.split('\n')[line - 1]}\n\n> 为什么？\n> Say more.\n\n### Findings`)
      await expect(preview(page).locator('blockquote', { hasText: 'Say more.' })).toBeVisible()
    })
  })
}

// The arrangement is the choice of the user, so nothing may depend on a side.
for (const { name, split, sessionFirst } of [
  { name: 'the session at its right', split: 'split-group-right', sessionFirst: false },
  { name: 'the session at its left', split: 'split-group-right', sessionFirst: true },
  { name: 'the session above it', split: 'split-group-down', sessionFirst: true },
]) test.describe(`a document with ${name}`, () => {
  test.use({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  let project: FixtureProject
  let session: FakeSession
  const groups = (page: Page) => page.locator('[data-group-id]')
  const withSession = (page: Page) => groups(page).filter({ has: groupTab(page, session.name) })
  const withDocument = (page: Page) => groups(page).filter({ hasNot: groupTab(page, session.name) })

  test.beforeEach(async ({ page, request }) => {
    project = await provisionWorkspace(page, request, { files: FILES })
    session = new FakeSession(project, 'claude')
    session.cwd = project.path
    session.write('assistant', 'See `docs/plan.md`, `docs/report.md:' + LINE + '` and `src/cart.ts:40`.')
    await openFileViaSearch(page, 'docs/report.md')
    await button(page, 'Preview').click()
    await expect(preview(page).locator('.mermaid svg')).toBeVisible()
    await page.getByTestId(split).click() // Both groups show the document now.
    await groupTab(groups(page).nth(sessionFirst ? 0 : 1), 'docs/report.md').click()
    await activityPanel(page).getByText(session.name, { exact: true }).click()
    if (sessionFirst) await withDocument(page).getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(groups(page)).toHaveCount(2)
    await expect(groupTab(groups(page).nth(sessionFirst ? 0 : 1), session.name)).toBeVisible()
  })
  test.afterEach(async () => { try { session.dispose() } finally { await project.dispose() } })

  test('a file name in the session opens where the document is, and the session stays', async ({ page }) => {
    await button(page, 'Show chat').click()
    const chat = withSession(page).getByTestId('chat-scroller')
    const document = withDocument(page)
    await chat.getByText(`docs/report.md:${LINE}`, { exact: true }).click()
    await expect.poll(async () => Math.abs(await below(page, preview(page).getByText('Part 5 starts here')))).toBeLessThan(30)
    await chat.getByText('src/cart.ts:40', { exact: true }).click()
    await expect(document.locator('.cm-activeLine')).toHaveText('const v40 = 40')
    await chat.getByText('docs/plan.md', { exact: true }).click()
    await expect(document.getByRole('heading', { name: 'Report' })).toBeInViewport()
    await expect(chat).toBeVisible()
    await expect(groups(page)).toHaveCount(2)
  })

  test('a paragraph or a selection goes into the input of the session, chat and terminal', async ({ page }) => {
    const paragraph = preview(page).getByText('Part 3 starts here')
    const line = DOC.split('\n').findIndex(text => text.startsWith('Part 3')) + 1
    const quote = async (remark: string) => {
      await paragraph.scrollIntoViewIfNeeded()
      await paragraph.hover()
      await button(page, 'Comment').click()
      await page.getByRole('textbox', { name: 'Comment' }).fill(remark)
      await button(page, `To ${session.name}`).click()
    }
    await button(page, 'Show chat').click()
    const input = withSession(page).getByPlaceholder('Message')
    await quote('为什么？')
    await expect(input).toHaveValue(`docs/report.md:${line}\n> ${DOC.split('\n')[line - 1]}\n为什么？`)
    await input.fill('')
    await paragraph.evaluate(el => getSelection()!.setBaseAndExtent(el.firstChild!, 0, el.firstChild!, 6))
    await quote('Which?')
    await expect(input).toHaveValue(`docs/report.md:${line}\n> Part 3\nWhich?`)
    await button(page, 'Show terminal').click()
    await expect(page.locator('.xterm-screen')).toBeVisible()
    await quote('In the terminal')
    await expect.poll(() => terminalText(page.locator('.yaco-terminal-xterm'))).toContain('In the terminal')
    await button(page, 'Show chat').click()
    await expect(withSession(page).getByTestId('chat-scroller').getByText('See docs/plan.md')).toBeVisible()
    await expect(page.locator('.chat-bubble')).toHaveCount(0) // Nothing was sent.
    expect(readFileSync(file(), 'utf8')).toBe(DOC)
  })

  test('a quote goes to the session on screen, not to one behind the document', async ({ page }) => {
    const hidden = new FakeSession(project, 'codex')
    try {
      await groupTab(withDocument(page), 'docs/report.md').dblclick()
      await groupTab(page, session.name).dblclick() // Not a preview, which the next session replaces.
      await groupTab(withDocument(page), 'docs/report.md').click()
      await activityPanel(page).getByText(hidden.name, { exact: true }).click()
      await expect(groupTab(withSession(page), hidden.name)).toBeVisible()
      await paneDragDrop(page, tabSel(hidden.name), groupBgSel((await withDocument(page).getAttribute('data-group-id'))!))
      await groupTab(groups(page).filter({ has: groupTab(page, hidden.name) }), 'docs/report.md').click()
      await preview(page).getByText('Part 1 starts here').hover()
      await button(page, 'Comment').click()
      await expect(button(page, `To ${session.name}`)).toBeVisible()
      await expect(button(page, `To ${hidden.name}`)).toBeHidden()
    } finally { hidden.dispose() }
  })

  test('a file that loads late does not take the keyboard', async ({ page }) => {
    await button(page, 'Show chat').click()
    let load = () => {}
    let asked = 0 // First a look if the file is there, then its text.
    const waits = new Promise<void>(resolve => { load = resolve })
    await page.route(/\/content\?path=src%2Fcart\.ts/, async route => { if (asked++ > 0) await waits; await route.continue() })
    await withSession(page).getByText('src/cart.ts:40', { exact: true }).click()
    await expect(groupTab(withDocument(page), 'src/cart.ts')).toBeVisible()
    const input = withSession(page).getByPlaceholder('Message')
    await input.click()
    await input.pressSequentially('one ')
    load()
    await expect(withDocument(page).locator('.cm-activeLine')).toHaveText('const v40 = 40')
    await page.keyboard.type('two')
    await expect(input).toHaveValue('one two')
  })

  const file = () => join(project.path, 'docs/report.md')
})

test.describe('on a phone', () => {
  test.use(DEVICES.phone)

  test('a wide table and a diagram are readable, and scroll inside the page', async ({ page, request }) => {
    const project = await provisionWorkspace(page, request, { files: FILES })
    try {
      await openFileViaSearch(page, 'docs/report.md')
      await button(page, 'Preview').tap()
      const svg = preview(page).locator('.mermaid svg')
      await expect(svg).toBeVisible()
      expect(await svg.evaluate((el: SVGSVGElement) => el.getBoundingClientRect().width / el.viewBox.baseVal.width)).toBeGreaterThan(0.6)
      for (const cell of await preview(page).locator('td:nth-child(2), td:nth-child(3)').all()) expect((await cell.boundingBox())!.width).toBeGreaterThan(130)
      expect(await preview(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    } finally { await project.dispose() }
  })

  test('an edited file is saved with one tap, and stays open', async ({ page, request }) => {
    const project = await provisionWorkspace(page, request, { files: { 'notes.md': 'one\n' } })
    try {
      await openFileViaSearch(page, 'notes.md')
      await page.locator('.cm-content').tap()
      await expect(button(page, 'Save')).toBeHidden()
      await page.keyboard.type('X')
      await button(page, 'Save').tap()
      await expect.poll(() => readFileSync(join(project.path, 'notes.md'), 'utf8')).toContain('X')
      await expect(button(page, 'Save')).toBeHidden()
      await expect(page.locator('.cm-content')).toBeVisible()
    } finally { await project.dispose() }
  })
})
