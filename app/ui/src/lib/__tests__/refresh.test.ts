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

  it('does not wait for a run that hangs', async () => {
    const { ends, task, flush } = manual()
    const call = coalesce(task)
    void call()
    void call()
    vi.advanceTimersByTime(15_000)
    void call()
    expect(task).toHaveBeenCalledTimes(2)
    void call()
    ends[1]()
    await flush()
    expect(task).toHaveBeenCalledTimes(3)
  })
})

it('keepEqual keeps the identity of equal content', () => {
  const prev = [{ name: 'a', tags: ['x'] }]
  expect(keepEqual(prev, [{ name: 'a', tags: ['x'] }])).toBe(prev)
  const next = [{ name: 'a', tags: ['y'] }]
  expect(keepEqual(prev, next)).toBe(next)
})
