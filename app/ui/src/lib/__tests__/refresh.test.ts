import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesce, keepEqual } from '../refresh'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A task whose runs end when the test says so. */
function manual() {
  const ends: Array<() => void> = []
  const task = vi.fn(() => new Promise<void>(resolve => { ends.push(resolve) }))
  return { ends, task, flush: () => vi.advanceTimersByTimeAsync(0) }
}

describe('coalesce', () => {
  it('shares one more run between all calls during a run', async () => {
    const { ends, task, flush } = manual()
    const call = coalesce(task)
    void call()
    let done = false
    void call().then(() => { done = true })
    void call()
    expect(task).toHaveBeenCalledTimes(1)

    ends[0]()
    await flush()
    expect(task).toHaveBeenCalledTimes(2)
    expect(done).toBe(false) // The run that a caller waits for started after its call.

    ends[1]()
    await flush()
    expect(done).toBe(true)
    expect(task).toHaveBeenCalledTimes(2)
    void call()
    expect(task).toHaveBeenCalledTimes(3)
  })

  it('ends a run that hangs, and the call that waits for it gets its own run', async () => {
    const signals: AbortSignal[] = []
    const task = vi.fn((signal: AbortSignal) => {
      signals.push(signal)
      return signals.length === 1 ? new Promise<void>(() => {}) : Promise.resolve()
    })
    const call = coalesce(task)
    void call()
    let done = false
    void call().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(29_999)
    expect(task).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(signals.map(signal => signal.aborted)).toEqual([true, false])
    expect(done).toBe(true)
  })
})

it('keepEqual keeps the identity of equal content', () => {
  const prev = [{ name: 'a', tags: ['x'] }]
  expect(keepEqual(prev, [{ name: 'a', tags: ['x'] }])).toBe(prev)
  const next = [{ name: 'a', tags: ['y'] }]
  expect(keepEqual(prev, next)).toBe(next)
})
