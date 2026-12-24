import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { explorerRow, openPinnedFile, provisionWorkspace } from './helpers/workspace'

// A browser opens at most 6 HTTP/1.1 connections to one server, for all its pages together.
const PAGES = 7

test(`${PAGES} pages in one browser load, save and follow the disk`, async ({ context, request }) => {
  const first = await context.newPage()
  const project = await provisionWorkspace(first, request, { files: { 'note.txt': 'one\n' } })
  try {
    await openPinnedFile(first, 'note.txt')
    for (let n = 1; n < PAGES; n++) {
      const page = await context.newPage()
      await page.goto('/')
      await page.locator('button', { hasText: project.name }).first().click()
      await expect(explorerRow(page, 'note.txt')).toBeVisible()
    }

    await first.locator('.cm-content').click()
    await first.keyboard.type('two')
    await first.keyboard.press('ControlOrMeta+s')
    await expect.poll(() => readFileSync(join(project.path, 'note.txt'), 'utf8')).toContain('two')

    writeFileSync(join(project.path, 'later.txt'), '')
    for (const page of context.pages()) await expect(explorerRow(page, 'later.txt')).toBeVisible()
  } finally {
    await project.dispose()
  }
})
