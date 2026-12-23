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

  test('the reading position survives a project switch', async ({ page, request }) => {
    const other = await createFixtureProject(request)
    const project = await provisionWorkspace(page, request)
    const fileName = uniqueFileName('reading_position.md')
    const content = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}`).join('\n\n')
    const scroller = page.locator('.markdown-preview')
    const scrollTop = () => scroller.evaluate((el) => el.scrollTop)

    try {
      await createTestFile(page, project.name, fileName, content)
      await openFileViaSearch(page, fileName)
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await scroller.getByText('Paragraph 0', { exact: true }).waitFor()
      await scroller.hover()
      await page.mouse.wheel(0, 2000)
      await expect.poll(scrollTop).toBeGreaterThan(1500)
      await page.waitForTimeout(500) // the position is saved after scrolling stops
      const before = await scrollTop()

      await selectProject(page, other.name)
      await expect(scroller).toHaveCount(0)
      await selectProject(page, project.name)

      await expect.poll(async () => Math.abs(await scrollTop() - before)).toBeLessThan(40)
    } finally {
      await project.dispose()
      await other.dispose()
    }
  })
})
