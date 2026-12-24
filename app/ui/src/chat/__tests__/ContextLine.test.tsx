// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ContextLine } from '../ContextLine'
import type { SessionContext } from '../transcript'

afterEach(cleanup)

const M = 1_000_000
const textOf = (context: SessionContext | undefined) => {
  cleanup()
  render(<ContextLine context={context} />)
  return screen.getByTestId('chat-context').textContent
}

describe('ContextLine', () => {
  it('says the model and what is left', () => {
    expect(textOf({ model: 'Opus 5.6', effort: 'medium', tokens: { used: 410_000, window: M, left: 59 } })).toBe('Opus 5.6 medium · 59% left (1M)')
    expect(textOf({ model: 'gpt-6.3-astra', effort: 'medium', tokens: { used: 90_000, window: 380_000, left: 80 } })).toBe('gpt-6.3-astra medium · 80% left (380k)')
    expect(textOf({ model: 'Opus 5.6', effort: null, tokens: { used: M, window: M, left: 0 } })).toBe('Opus 5.6 · 0% left (1M)')
  })
  it('gives no percent without a window', () => {
    expect(textOf({ model: 'Opus 4.6', effort: 'high', tokens: { used: 419_600, window: null, left: null } })).toBe('Opus 4.6 high · 420k used')
  })
  it('says only what is known, and stays when that is nothing', () => {
    expect(textOf({ model: 'Opus 5.6', effort: 'medium', tokens: null })).toBe('Opus 5.6 medium')
    expect(textOf({ tokens: { used: 90_000, window: 380_000, left: 80 } })).toBe('80% left (380k)')
    expect(textOf({ model: 'gpt-6.3-astra', effort: 'medium' })).toBe('')
    expect(textOf({})).toBe('')
    expect(textOf(undefined)).toBe('')
  })
  it('warns from 20% down', () => {
    const low = (left: number) => {
      textOf({ model: 'm', tokens: { used: 1, window: M, left } })
      return screen.getByText(`${left}% left (1M)`).hasAttribute('data-low')
    }
    expect([21, 20, 0].map(low)).toEqual([false, true, true])
  })
})
