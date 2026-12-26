// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, within } from '@testing-library/react'
import type { ProviderAccounts, ProviderUsage } from '../../types'

const NOW = Date.parse('2026-12-07T00:00:00Z')
const RESET = '2026-12-10T08:00:00Z'

const accounts: ProviderAccounts[] = [{
  provider: 'claude',
  live: { email: 'me@example.com', profile: 'me' },
  accounts: [
    { name: 'me', active: true },
    { name: 'friend', active: false },
    { name: 'limited', active: false },
    { name: 'old', active: false, expired: true },
  ],
}]

const friendUsage: ProviderUsage = {
  provider: 'claude',
  checkedAt: '2026-12-07T00:00:00Z',
  windows: [
    { window: 'weekly', percent: 76, resetsAt: RESET },
    { window: 'weekly', scope: 'Fable', percent: 3, resetsAt: RESET },
  ],
}

vi.mock('../../hooks/useApi', () => ({
  useAccounts: () => ({
    accounts,
    error: null,
    quotas: { 'claude/me': null, 'claude/friend': friendUsage, 'claude/limited': { ...friendUsage, error: { code: 'RATE_LIMIT', message: 'wait' } } },
    use: vi.fn(),
    save: vi.fn(),
  }),
}))

const { AccountList } = await import('../AccountList')

afterEach(cleanup)

describe('AccountList', () => {
  it('shows every quota window of an account, labelled like the quota rail', () => {
    const { container } = render(<AccountList nowMs={NOW} onSwitched={() => {}} />)
    const row = container.querySelector<HTMLElement>('[data-account="friend"]')!
    expect(within(row).getByText('Weekly', { exact: false }).nextSibling?.textContent).toBe('76%')
    expect(within(row).getByText('Fable', { exact: false }).nextSibling?.textContent).toBe('3%')
    expect(row.querySelectorAll('[data-window]')).toHaveLength(2)
  })

  it('marks the last known numbers, when a newer read failed', () => {
    const { container } = render(<AccountList nowMs={NOW} onSwitched={() => {}} />)
    const quota = (name: string) => container.querySelector(`[data-account="${name}"] [data-window]`)!.parentElement!
    expect(quota('limited').title).toMatch(/^From .*: wait$/)
    expect(quota('friend').title).toBe('')
  })

  it('shows a dash for an account whose quota is unavailable', () => {
    const { container } = render(<AccountList nowMs={NOW} onSwitched={() => {}} />)
    const row = container.querySelector<HTMLElement>('[data-account="me"]')!
    expect(row.textContent).toContain('—')
    expect(row.querySelectorAll('[data-window]')).toHaveLength(0)
  })

  it('tells to sign in again and offers no switch for an expired account', () => {
    const { container } = render(<AccountList nowMs={NOW} onSwitched={() => {}} />)
    const row = container.querySelector<HTMLElement>('[data-account="old"]')!
    expect(row.textContent).toContain('Expired, sign in again')
    expect(within(row).getByRole<HTMLButtonElement>('button').disabled).toBe(true)
  })
})
