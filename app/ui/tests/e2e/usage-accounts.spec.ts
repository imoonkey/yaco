import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { ephemeralYacoHome } from './helpers/cleanup'

// The real path end to end: popover → /api/accounts → this checkout's
// `yaco agent account` → files in the ephemeral YACO_HOME. Provider homes and
// provider CLIs are the hermetic ones playwright.config.ts gives the server.

function idToken(email: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ email })}.sig`
}

function codexLogin(who: string) {
  return {
    auth_mode: 'chatgpt',
    tokens: {
      id_token: idToken(`${who}@example.com`),
      access_token: `e2e-access-${who}`,
      refresh_token: `e2e-refresh-${who}`,
      account_id: `acct-${who}`,
    },
    last_refresh: '2026-12-01T00:00:00Z',
  }
}

function writePrivate(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  writeFileSync(path, JSON.stringify(value))
  chmodSync(path, 0o600)
}

test('Save and Use in the usage popover save and switch the codex login', async ({ page }) => {
  const home = ephemeralYacoHome()
  test.skip(!home, 'needs the isolated e2e server (its provider homes are fixtures)')
  const liveAuth = join(home!, 'providers', 'codex', 'auth.json')
  writePrivate(liveAuth, codexLogin('me'))
  writePrivate(join(home!, 'accounts', 'codex', 'friend@example.com.json'), codexLogin('friend'))

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator('button[aria-controls="usage-quota-details"]').click()

  const accounts = page.getByRole('region', { name: 'Usage details' }).getByRole('region', { name: 'Accounts' })
  const codex = accounts.locator('[data-provider="codex"]')
  const me = codex.locator('[data-account="me@example.com"]')
  const friend = codex.locator('[data-account="friend@example.com"]')

  // The live login is not saved yet: Save names its profile by its email.
  await expect(friend).toBeVisible()
  await expect(me).toHaveCount(0)
  await codex.getByRole('button', { name: 'Save the current codex login' }).click()
  await expect(me.getByText('Active', { exact: true })).toBeVisible()
  await expect(codex.getByRole('button', { name: 'Save the current codex login' })).toHaveCount(0)
  // Each row's quota is fetched by name: the live one from the live home, the
  // inactive one from a temp home; both reach the stub app-server.
  await expect(me).toContainText('42%')
  await expect(friend).toContainText('42%')

  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/accounts/use') && response.status() === 200),
    friend.getByRole('button', { name: 'Use codex account friend@example.com' }).click(),
  ])

  await expect(friend.getByText('Active', { exact: true })).toBeVisible()
  await expect(me.getByRole('button', { name: 'Use codex account me@example.com' })).toBeVisible()
  await expect(accounts.getByRole('status')).toContainText('restart')
  expect(JSON.parse(readFileSync(liveAuth, 'utf8')).tokens.account_id).toBe('acct-friend')
})
