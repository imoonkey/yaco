import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import {
  activityPanel, createFixtureProject, explorerRow, requireEphemeralHome, runTag, seedSession, selectProject, waitForAppReady,
  type FixtureProject,
} from './helpers/workspace'

// A project that opens again shows its last known lists while the server still thinks. A click
// on such a row goes to the session of the row, or nowhere.

let first: FixtureProject
let second: FixtureProject
test.beforeEach(async ({ request }) => {
  first = await createFixtureProject(request)
  second = await createFixtureProject(request)
})
test.afterEach(async () => { await first.dispose(); await second.dispose() })

const row = (page: Page, name: string) => activityPanel(page).locator('.session-row').filter({ hasText: name })
const seed = (handle: string, createdAt: string) =>
  seedSession({ handle, status: 'idle', statusEnteredAt: createdAt, createdAt, sessionPath: first.path, spawnedBy: 'user:web', pid: process.pid })
const forget = (handle: string) => rmSync(join(requireEphemeralHome(), 'sessions', `${handle}.json`))

test('the last known rows show at once, and a click on them never reaches another session', async ({ page }) => {
  const tag = runTag()
  const [renamed, reused] = [seed(`renamed-${tag}`, '2026-01-01T00:00:00.000Z'), seed(`reused-${tag}`, '2026-01-02T00:00:00.000Z')]
  const terminals: string[] = []
  page.on('websocket', socket => { if (socket.url().includes('/ws/terminal/')) terminals.push(socket.url()) })

  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, first.name)
  await expect(row(page, renamed)).toBeVisible({ timeout: 15_000 })
  await expect(explorerRow(page, 'README.md')).toBeVisible()
  await selectProject(page, second.name)
  await expect(row(page, renamed)).toHaveCount(0)

  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route(url => url.pathname === '/api/sessions' || url.pathname.startsWith('/api/files/'), async route => { await held; await route.continue() })
  forget(renamed)
  seed(`new-name-${tag}`, '2026-01-01T00:00:00.000Z')
  forget(reused)
  seed(reused, '2026-01-09T00:00:00.000Z')

  await page.locator('button', { hasText: first.name }).first().click()
  await expect(row(page, renamed)).toBeVisible()
  await expect(explorerRow(page, 'README.md')).toBeVisible()
  await row(page, reused).click()
  await row(page, renamed).click()
  expect(terminals).toEqual([])

  answer()
  await expect(row(page, `new-name-${tag}`)).toBeVisible()
  await expect(page.getByText(`The session ${reused} has ended`)).toBeVisible()
  await expect.poll(() => terminals.length).toBe(1)
  expect(terminals[0]).toContain(`new-name-${tag}`)
})
