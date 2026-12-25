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

/** `first` was open with one session and opens again. The server holds its answers until `answer`. */
async function openAgain(page: Page, handle: string, meanwhile: () => void) {
  seed(handle, '2026-01-01T00:00:00.000Z')
  const terminals: string[] = []
  page.on('websocket', socket => { if (socket.url().includes('/ws/terminal/')) terminals.push(socket.url()) })
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, first.name)
  await expect(row(page, handle)).toBeVisible({ timeout: 15_000 })
  await expect(explorerRow(page, 'README.md')).toBeVisible()
  await selectProject(page, second.name)
  await expect(row(page, handle)).toHaveCount(0)

  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  await page.route(url => url.pathname === '/api/sessions' || url.pathname.startsWith('/api/files/'), async route => { await held; await route.continue() })
  meanwhile()
  await page.locator('button', { hasText: first.name }).first().click()
  await expect(row(page, handle)).toBeVisible()
  await expect(explorerRow(page, 'README.md')).toBeVisible()
  return { answer, terminals }
}

test('the last known rows show at once, and a click on one opens its session by the new name', async ({ page }) => {
  const [name, newName] = [`old-${runTag()}`, `new-${runTag()}`]
  const { answer, terminals } = await openAgain(page, name, () => { forget(name); seed(newName, '2026-01-01T00:00:00.000Z') })
  await row(page, name).click()
  expect(terminals).toEqual([])
  answer()
  await expect(row(page, newName)).toBeVisible()
  await expect.poll(() => terminals.length).toBeGreaterThan(0)
  expect(terminals.every(url => url.includes(newName))).toBe(true)
})

test('a click on the last known row of an ended session does not open the new one with its name', async ({ page }) => {
  const name = `reused-${runTag()}`
  const { answer, terminals } = await openAgain(page, name, () => { seed(name, '2026-01-09T00:00:00.000Z') })
  await row(page, name).click()
  answer()
  await expect(page.getByText(`The session ${name} has ended`)).toBeVisible()
  expect(terminals).toEqual([])
  await row(page, name).click()
  await expect.poll(() => terminals.length).toBeGreaterThan(0)
})
