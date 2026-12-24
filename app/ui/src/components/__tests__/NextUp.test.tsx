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

const FIRST = item('first', 9)

describe('NextUp', () => {
  it('opens the first one in the order of the bell and counts the rest', () => {
    const onOpen = vi.fn()
    render(<NextUp waiting={[FIRST, item('old', 1), item('mid', 2)]} viewed={null} onOpen={onOpen} />)
    expect(screen.getByText('Question of first')).toBeTruthy()
    expect(screen.getByText('2 more')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledWith(FIRST)
  })

  it('leaves out the session on the screen, and says nothing when none is left', () => {
    const { container } = render(<NextUp waiting={[FIRST]} viewed={{ project: 'shop', sessionName: 'first' }} onOpen={vi.fn()} />)
    expect(container.textContent).toBe('')
    expect(container.querySelector('.next-up-place')).toBeTruthy()
  })

  it('keeps its session below a pointer, also when that one no longer waits', () => {
    const onOpen = vi.fn()
    const strip = (waiting: AttentionItem[]) => <NextUp waiting={waiting} viewed={null} onOpen={onOpen} />
    const { container, rerender } = render(strip([FIRST]))
    fireEvent.pointerEnter(screen.getByRole('button'))
    rerender(strip([item('other', 3), item('third', 4)]))
    expect(screen.getByText('Question of first')).toBeTruthy()
    expect(screen.queryByText('1 more')).toBeNull()
    rerender(strip([]))
    fireEvent.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledWith(FIRST)
    fireEvent.pointerLeave(screen.getByRole('button'))
    expect(container.textContent).toBe('')
  })

  it('leaves the focus where it is on a click', () => {
    render(<NextUp waiting={[FIRST]} viewed={null} onOpen={vi.fn()} />)
    expect(fireEvent.mouseDown(screen.getByRole('button'))).toBe(false)
  })
})
