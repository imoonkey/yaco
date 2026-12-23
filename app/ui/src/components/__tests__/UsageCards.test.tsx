// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { UsageCards } from '../UsageCards'
import { compactGroups } from '../usageModel'

afterEach(cleanup)

it('shows why the live login was not saved, beside its quota', () => {
  const groups = compactGroups([{
    provider: 'codex',
    checkedAt: '2026-12-23T00:00:00Z',
    windows: [{ window: '7d', percent: 16 }],
    saveError: { code: 'LOCK', message: 'profile in use' },
  }])
  render(<UsageCards groups={groups} />)
  expect(screen.getByText('Login not saved: profile in use')).toBeTruthy()
  expect(screen.getByText('16% used')).toBeTruthy()
})
