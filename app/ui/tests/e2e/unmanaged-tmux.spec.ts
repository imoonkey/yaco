import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handAgentScript } from '../../../../cli/test/helpers/hand-agent'
import { DEVICES } from './helpers/chat'
import { ephemeralYacoHome } from './helpers/cleanup'
import { activityPanel, createFixtureProject, runTag, selectProject, sectionHeader, waitForAppReady, type FixtureProject } from './helpers/workspace'

const YACO = fileURLToPath(new URL('../../../../cli/bin/yaco.mjs', import.meta.url))
const tmux = (...args: string[]) => execFileSync('tmux', args, { encoding: 'utf-8' }).trim()
const isThere = (name: string) => tmux('list-sessions', '-F', '#{session_name}').split('\n').includes(name)
const type = (name: string, line: string) => {
  tmux('send-keys', '-t', `=${name}:`, '-l', line)
  tmux('send-keys', '-t', `=${name}:`, 'Enter')
}

// The agent of two tests is a copy of bash.
const KILLED = 'macOS kills a copy of its own bash'

let project: FixtureProject
let name: string
test.beforeEach(async ({ request }) => {
  project = await createFixtureProject(request, 'hand')
  name = `mine-${runTag()}`
  // As a person does in any terminal: yaco takes no part in it.
  tmux('new-session', '-d', '-s', name, '-c', project.path, 'exec bash --norc')
})
test.afterEach(async () => {
  if (isThere(name)) tmux('kill-session', '-t', `=${name}`)
  await project.dispose()
})

test('a tmux session opened by hand is a terminal, an agent while one runs in it, and asks before it is closed', async ({ page }) => {
  test.skip(process.platform === 'darwin', KILLED)
  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  const row = activityPanel(page).locator('.group', { hasText: name })
  await expect(row.getByText('not managed')).toBeVisible()

  await row.getByText(name).click()
  await expect(page.locator('.yaco-terminal-xterm')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show chat', exact: true })).toHaveCount(0)
  await expect.poll(() => tmux('list-clients', '-t', `=${name}`)).not.toBe('')

  const agent = join(project.path, 'claude')
  copyFileSync('/bin/bash', agent)
  writeFileSync(join(project.path, 'agent.sh'), handAgentScript(YACO))
  type(name, `${agent} agent.sh`)
  type(name, `SessionStart ${JSON.stringify({ session_id: `hand-${name}`, cwd: project.path })}`)
  await expect(row.getByText('not managed')).toHaveCount(0)
  await expect(row.getByLabel('idle')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show chat', exact: true })).toBeVisible()
  type(name, `UserPromptSubmit ${JSON.stringify({ session_id: `hand-${name}`, prompt_id: 't1' })}`)
  await expect(row.getByLabel('processing')).toBeVisible()

  type(name, `SessionEnd ${JSON.stringify({ session_id: `hand-${name}` })}`)
  type(name, 'quit')
  await expect(row.getByText('not managed')).toBeVisible()

  await row.getByRole('button', { name: `Kill session ${name}` }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('yaco did not start it')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(isThere(name)).toBe(true)
  await row.getByRole('button', { name: `Kill session ${name}` }).click()
  await dialog.getByRole('button', { name: 'Kill' }).click()
  await expect(row).toHaveCount(0)
  await expect.poll(() => isThere(name)).toBe(false)
  expect(existsSync(join(ephemeralYacoHome()!, 'sessions', `${name}.json`))).toBe(false)
})

test('the kill of an agent that was started by hand leaves the other panes of the user', async ({ page }) => {
  test.skip(process.platform === 'darwin', KILLED)
  const agent = join(project.path, 'claude')
  copyFileSync('/bin/bash', agent)
  writeFileSync(join(project.path, 'agent.sh'), handAgentScript(YACO))
  type(name, `${agent} agent.sh`)
  type(name, `SessionStart ${JSON.stringify({ session_id: `hand-${name}`, cwd: project.path })}`)
  await expect.poll(() => existsSync(join(ephemeralYacoHome()!, 'sessions', `${name}.json`))).toBe(true)
  tmux('split-window', '-t', `=${name}:`, '-c', project.path, 'exec bash --norc')

  await page.goto('/')
  await waitForAppReady(page)
  await selectProject(page, project.name)
  const row = activityPanel(page).locator('.group', { hasText: name })
  await row.getByRole('button', { name: `Kill session ${name}` }).click()
  await expect(row.getByText('not managed')).toBeVisible()
  expect(tmux('list-panes', '-t', `=${name}:`, '-F', '#{pane_id}').split('\n')).toHaveLength(1)
})

test('a row of an agent that ended meanwhile closes nothing', async ({ request }) => {
  const res = await request.post(`/api/sessions/${name}/close`, { data: { provider: 'claude' } })
  expect(res.status()).toBe(409)
  expect(isThere(name)).toBe(true)
})

test.describe('on a phone', () => {
  test.use(DEVICES.phone)
  test('it opens as a terminal, not as a chat', async ({ page }) => {
    await page.goto('/')
    await waitForAppReady(page)
    await selectProject(page, project.name)
    await expect(sectionHeader(page, 'Sessions')).toBeVisible()
    await page.getByText(name, { exact: true }).first().click()
    await expect(page.locator('.yaco-terminal-xterm')).toBeVisible()
    await expect(page.getByTestId('chat-view')).toHaveCount(0)
  })
})
