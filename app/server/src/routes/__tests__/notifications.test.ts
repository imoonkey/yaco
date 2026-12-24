import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { broadcastChange, emitRefresh, EVENT_BYTES, MAX_UNSENT_BYTES } from '../../lib/notify'
import { SSE_HEARTBEAT_MS } from '../../lib/constants'
import { notificationRoutes } from '../notifications'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function connect() {
  const res = await notificationRoutes.request('/stream')
  return res.body!.getReader()
}

it('keeps no timer of a page that is gone', async () => {
  const page = await connect()
  await page.read()
  await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS)
  expect(vi.getTimerCount()).toBe(1)

  await page.cancel()
  await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS)
  expect(vi.getTimerCount()).toBe(0)
})

it('ends the stream of a client that does not read, and keeps the others', async () => {
  const stalled = await connect()
  const page = await connect()
  await page.read()
  const signal = 'x'.repeat(MAX_UNSENT_BYTES / 10)
  let got = 0
  for (let i = 0; i < 30; i++) {
    emitRefresh(signal)
    got += (await page.read()).value!.length
  }
  expect(got).toBeGreaterThan(30 * signal.length)

  let held = 0
  for (let next = await stalled.read(); !next.done; next = await stalled.read()) held += next.value.length
  expect(held).toBeLessThan(2 * MAX_UNSENT_BYTES)
  await page.cancel()
})

it('counts also the events without data', async () => {
  const stalled = await connect()
  const events = MAX_UNSENT_BYTES / EVENT_BYTES
  for (let i = 0; i < 3 * events; i++) broadcastChange('ui-state:changed')

  let held = 0
  for (let next = await stalled.read(); !next.done; next = await stalled.read()) held++
  expect(held).toBeLessThan(2 * events)
})
