import { test, expect } from '@playwright/test'
import {
  provisionWorkspace,
  createFixtureProject,
  selectProject,
  createTestFile,
  openFileViaSearch,
  uniqueFileName,
} from './helpers/workspace'

test.describe('Markdown preview', () => {
  // The panel tree sets `select-none` for its pane drags and that inherits into
  // every panel, so a reading surface has to opt back in or its text cannot be
  // selected or copied at all.
  test('rendered text can be selected for copying', async ({ page, request }) => {
    const project = await provisionWorkspace(page, request)
    const fileName = uniqueFileName('selectable_preview.md')

    try {
      await createTestFile(page, project.name, fileName, '# Heading\n\nSELECTABLE_PARAGRAPH_TEXT here.\n')
      await openFileViaSearch(page, fileName)
      await page.getByRole('button', { name: 'Preview', exact: true }).click()

      const paragraph = page.locator('.markdown-preview p', { hasText: 'SELECTABLE_PARAGRAPH_TEXT' })
      await paragraph.waitFor()
      const box = (await paragraph.boundingBox())!

      await page.mouse.move(box.x + 3, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2, { steps: 10 })
      await page.mouse.up()

      const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
      expect(selected).toContain('SELECTABLE_PARAGRAPH_TEXT')
    } finally {
      await project.dispose()
    }
  })

  for (const { view, button, selector } of [
    { view: 'Edit', button: 'Edit', selector: '.cm-scroller' },
    { view: 'Preview', button: 'Preview', selector: '.markdown-preview' },
    { view: 'Split (editor)', button: 'Split preview right', selector: '.cm-scroller' },
    { view: 'Split (preview)', button: 'Split preview right', selector: '.markdown-preview' },
  ]) {
    test(`the reading position survives project switches in ${view}`, async ({ page, request }) => {
      const other = await createFixtureProject(request)
      const project = await provisionWorkspace(page, request)
      const fileName = uniqueFileName('reading_position.md')
      const content = Array.from({ length: 200 }, (_, i) => i % 5 ? `Paragraph ${i}` : `Paragraph ${i}` + ' wrapped text'.repeat(i ? 60 : 0)).join('\n\n')
      const scroller = page.locator(selector)
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop)
      // What the reader sees: the block at the top edge and how far it is scrolled.
      // The editor only estimates heights above the viewport, so scrollTop can differ.
      const topBlock = () => scroller.evaluate((el) => {
        const top = el.getBoundingClientRect().top
        const block = [...el.querySelectorAll('.cm-line, .markdown-block')]
          .find((b) => b.getBoundingClientRect().bottom > top + 1)!
        return { text: block.textContent, offset: block.getBoundingClientRect().top - top }
      })

      try {
        await createTestFile(page, project.name, fileName, content)
        await openFileViaSearch(page, fileName)
        await page.getByRole('button', { name: button, exact: true }).click()
        await scroller.getByText('Paragraph 0', { exact: true }).waitFor()
        await scroller.hover()
        await page.mouse.wheel(0, 2000)
        await expect.poll(scrollTop).toBeGreaterThan(1500)
        await page.waitForTimeout(500) // the position is saved after scrolling stops
        const before = await topBlock()

        // Two round trips: a small error in each restore must not add up.
        for (let trip = 0; trip < 2; trip++) {
          await selectProject(page, other.name)
          await expect(scroller).toHaveCount(0)
          await selectProject(page, project.name)
          await scroller.waitFor()
          await page.waitForTimeout(800) // let the restore and the pane sync settle
          const after = await topBlock()
          expect(after.text).toBe(before.text)
          expect(Math.abs(after.offset - before.offset)).toBeLessThan(10)
        }
      } finally {
        await project.dispose()
        await other.dispose()
      }
    })
  }

  test('HTML of a file runs nothing in the page, and a diagram draws', async ({ page, request }) => {
    const project = await provisionWorkspace(page, request)
    const fileName = uniqueFileName('html_preview.md')
    const mark = (name: string) => `window.ran = '${name}'`
    await createTestFile(page, project.name, fileName, [
      `<img src="missing.png" onerror="${mark('image')}">`,
      `<svg onload="${mark('svg')}"></svg>`,
      `# Title <img src=missing onerror="${mark('heading')}">`,
      `<iframe srcdoc="<script>parent.ran = 'frame'</script>"></iframe>`,
      `<details open ontoggle="${mark('toggle')}"><summary>More</summary>DETAILS_TEXT</details>`,
      '```mermaid\ngraph TD\n  A[First label] --> B[Second label]\n```',
    ].join('\n\n'))
    await openFileViaSearch(page, fileName)
    await page.getByRole('button', { name: 'Preview', exact: true }).click()

    const preview = page.locator('.markdown-preview')
    await expect(preview.getByText('DETAILS_TEXT')).toBeVisible()
    await expect(preview.locator('svg').getByText('First label')).toBeVisible()
    await expect(preview.locator('img')).toHaveCount(2)
    await page.waitForTimeout(500) // An event of a missing image comes later.
    expect(await page.evaluate(() => (window as { ran?: string }).ran)).toBeUndefined()
  })
})
