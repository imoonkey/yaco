// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
    expect(container.textContent).toBe('')
  })

  it('goes on to the next session while the mouse rests on it', () => {
    const [second, third] = [item('second', 1), item('third', 2)]
    const onOpen = vi.fn()
    const strip = (waiting: AttentionItem[], sessionName: string) => <NextUp waiting={waiting} viewed={{ project: 'shop', sessionName }} onOpen={onOpen} />
    const { rerender } = render(strip([FIRST, second, third], 'none'))
    const button = screen.getByRole('button')
    fireEvent.pointerEnter(button)
    fireEvent.click(button, { detail: 1 })
    fireEvent.click(button, { detail: 2 })
    fireEvent.pointerMove(button) // Before the page shows the session.
    rerender(strip([FIRST, second, third], 'first'))
    expect(screen.getByText('Question of second')).toBeTruthy()
    rerender(strip([second, third], 'first'))
    fireEvent.click(button, { detail: 1 })
    rerender(strip([second, third], 'second'))
    fireEvent.click(button, { detail: 1 })
    expect(onOpen.mock.calls.map(([opened]) => opened)).toEqual([FIRST, second, third])
  })

  it('opens with its key the session that it names, but not from a dialog', () => {
    const onOpen = vi.fn()
    const strip = (waiting: AttentionItem[], asks = true) => <><NextUp waiting={waiting} viewed={null} onOpen={onOpen} />{asks && <div role="dialog" aria-modal="true" />}</>
    const { rerender } = render(strip([FIRST]))
    fireEvent.pointerEnter(screen.getByRole('button'))
    rerender(strip([item('other', 3), FIRST]))
    fireEvent.keyDown(window, { code: 'Digit0', metaKey: true })
    fireEvent.keyDown(window, { code: 'Digit0', metaKey: true, ctrlKey: true })
    expect(onOpen).not.toHaveBeenCalled()
    rerender(strip([item('other', 3), FIRST], false))
    fireEvent.keyDown(window, { code: 'Digit0', metaKey: true })
    fireEvent.keyDown(window, { code: 'Digit0', metaKey: true, ctrlKey: true })
    expect(onOpen.mock.calls).toEqual([[FIRST]])
  })

  it('leaves the focus where it is on a click', () => {
    render(<NextUp waiting={[FIRST]} viewed={null} onOpen={vi.fn()} />)
    expect(fireEvent.mouseDown(screen.getByRole('button'))).toBe(false)
  })
})

describe('NextUp hold', () => {
  const [X, Y] = [item('x', 1), item('y', 2)]
  const strip = (waiting: AttentionItem[], onOpen = vi.fn()) => <NextUp waiting={waiting} viewed={null} onOpen={onOpen} />

  it('stays for the focus when a pointer crosses it, and for the pointer when the focus leaves', () => {
    const { rerender } = render(strip([X]))
    const button = screen.getByRole('button')
    button.focus()
    rerender(strip([Y]))
    fireEvent.pointerEnter(button)
    fireEvent.pointerLeave(button)
    expect(document.activeElement).toBe(button)
    expect(screen.getByText('Question of x')).toBeTruthy()
    fireEvent.pointerEnter(button)
    fireEvent.blur(button)
    expect(screen.getByText('Question of x')).toBeTruthy()
    fireEvent.pointerLeave(button)
    expect(screen.getByText('Question of y')).toBeTruthy()
  })

  it('does not change below the second touch of a double tap', () => {
    vi.useFakeTimers()
    const { rerender } = render(strip([X, Y]))
    const button = screen.getByRole('button')
    fireEvent.pointerEnter(button, { pointerType: 'touch' })
    fireEvent.pointerLeave(button, { pointerType: 'touch' })
    rerender(strip([Y]))
    act(() => { vi.advanceTimersByTime(300) })
    fireEvent.pointerEnter(button, { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByText('Question of x')).toBeTruthy()
    fireEvent.pointerLeave(button, { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.getByText('Question of y')).toBeTruthy()
    vi.useRealTimers()
  })

  it('names an agent that waits before a task that is blocked for longer', () => {
    const task = { ...X, type: 'task_blocked', subject: { kind: 'task', project: 'shop', taskId: 't', sessionNames: ['gone'] } } as AttentionItem
    render(strip([task, Y]))
    expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Next: ' + (Y.subject as { sessionName: string }).sessionName)
    expect(screen.getByText('1 more')).toBeTruthy()
  })

  it('leaves out a task that has no session to open', () => {
    const task = { ...X, type: 'task_blocked', subject: { kind: 'task', project: 'shop', taskId: 't', sessionNames: [] } } as AttentionItem
    render(strip([task, Y]))
    expect(screen.getByText('Question of y')).toBeTruthy()
  })
})
