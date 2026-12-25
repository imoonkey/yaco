import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { createFixtureProject, explorerRow, mainGroup, openPinnedFile, selectProject } from './helpers/workspace'

// More than the server keeps watched for worktrees that no page shows.
const SLUGS = ['one', 'two', 'three', 'four', 'five']

test('each open page follows its worktree on the disk', async ({ context, request }) => {
  const project = await createFixtureProject(request, { files: { 'note.txt': 'before\n' } })
  const tree = (slug: string) => join(project.path, '.yaco/worktrees', slug)
  try {
    for (const slug of SLUGS) {
      execFileSync('git', ['worktree', 'add', '-q', '-b', `task/${slug}`, tree(slug)], { cwd: project.path, stdio: 'pipe' })
      const page = await context.newPage()
      await page.goto('/')
      await selectProject(page, project.name)
      await page.getByLabel('Select worktree').click()
      await page.getByRole('listbox', { name: 'Worktrees' }).getByRole('option').filter({ hasText: slug }).click()
      await expect(page.getByRole('button', { name: /^Worktree: / })).toContainText(slug)
      await openPinnedFile(page, 'note.txt')
      await expect(mainGroup(page).getByText('before')).toBeVisible()
    }

    for (const [n, slug] of SLUGS.entries()) {
      const page = context.pages()[n]
      writeFileSync(join(tree(slug), 'note.txt'), `after ${slug}\n`)
      writeFileSync(join(tree(slug), 'later.txt'), '')
      await expect(mainGroup(page).getByText(`after ${slug}`)).toBeVisible()
      await expect(explorerRow(page, 'later.txt')).toBeVisible()
    }
  } finally {
    await project.dispose()
  }
})
