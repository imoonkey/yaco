// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NextUp } from '../NextUp'
import type { AttentionItem } from '../../hooks/useAttention'

const item = (sessionName: string, tsMs: number): AttentionItem => ({
  generation: sessionName, type: 'session_blocked', tier: 'action', group: 'needs-you',
  subject: { kind: 'session', project: 'shop', sessionName }, title: 'Has a question', message: `Question of ${sessionName}`, tsMs, count: 1, interrupt: true,
} as AttentionItem)

afterEach(cleanup)

describe('NextUp', () => {
  it('opens the one that waits longest and counts the rest', () => {
    const onOpen = vi.fn()
    const oldest = item('old', 1)
    render(<NextUp waiting={[item('new', 3), oldest, item('mid', 2)]} viewed={null} onOpen={onOpen} />)
    expect(screen.getByText('Question of old')).toBeTruthy()
    expect(screen.getByText('2 more')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledWith(oldest)
  })

  it('leaves out the session on the screen', () => {
    render(<NextUp waiting={[item('old', 1)]} viewed={{ project: 'shop', sessionName: 'old' }} onOpen={vi.fn()} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('No other session waits for you')).toBeTruthy()
  })
})
