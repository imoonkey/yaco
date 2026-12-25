// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Clock } from '../Clock'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 0, 1, 10, 22, 30)) })
afterEach(() => { cleanup(); vi.useRealTimers() })
const shows = (time: string) => expect(screen.getByText(/:\d\d/).textContent).toContain(time)

it('changes with the minute, also after a sleep in which no timer ran', () => {
  render(<Clock />)
  act(() => { vi.advanceTimersByTime(30_000) })
  shows('10:23')
  vi.setSystemTime(new Date(2026, 0, 1, 14, 0, 40))
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  shows('02:00')
  act(() => { vi.advanceTimersByTime(20_000) })
  shows('02:01')
  act(() => { vi.advanceTimersByTime(60_000) })
  shows('02:02')
})

it('is right one minute after a sleep that no event tells', () => {
  render(<Clock />)
  act(() => { vi.advanceTimersByTime(30_000) })
  vi.setSystemTime(new Date(2026, 0, 1, 14, 0, 40))
  act(() => { vi.advanceTimersByTime(60_000) })
  shows('02:01')
  act(() => { vi.advanceTimersByTime(20_000) })
  shows('02:02')
})
