import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
const { openShownWorktrees, showWorktrees } = vi.hoisted(() => ({ openShownWorktrees: vi.fn(async () => {}), showWorktrees: vi.fn() }))
vi.mock('../open-worktree', () => ({ openShownWorktrees }))
vi.mock('../project-watcher', () => ({ showWorktrees }))
import { SSE_HEARTBEAT_MS } from '../constants'
import { broadcastAttention, broadcastChange, emitRefresh, EVENT_BYTES, MAX_UNSENT_BYTES, REMEMBER_MS } from '../notify'
import { sendNotifications } from '../notify-socket'

class FakeSocket extends EventEmitter {
  sent: { event: string; data: string }[] = []
  constructor(readonly reads: boolean) { super() }
  send(message: string, done: () => void) {
    this.sent.push(JSON.parse(message))
    if (this.reads) done()
  }
  terminate() { this.emit('close') }
}
function open(reads = true) {
  const socket = new FakeSocket(reads)
  sendNotifications(socket as unknown as WebSocket)
  return socket
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('sends each event with its data, a scoped signal once, and a heartbeat', () => {
  const page = open()
  broadcastChange('ui-state:changed')
  emitRefresh('git', [{ project: 'a' }])
  emitRefresh('sessions')
  vi.advanceTimersByTime(SSE_HEARTBEAT_MS)
  expect(page.sent).toEqual([
    { event: 'ui-state:changed', data: '' },
    { event: 'refresh:scoped', data: JSON.stringify({ channel: 'git', scopes: [{ project: 'a' }] }) },
    { event: 'refresh', data: 'sessions' },
    { event: 'heartbeat', data: '' },
  ])
  page.emit('close')
})

it('keeps no timer and no client of a page that is gone', () => {
  const page = open()
  page.emit('close')
  emitRefresh('git')
  expect(page.sent).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('knows the worktrees that a page shows until the page is gone', () => {
  const page = open()
  const shown = [{ project: 'a', worktree: '/a/wt' }]
  for (const bad of [{ shown: 'x' }, { shown: [null] }, { shown: [{ project: 'a' }] }]) page.emit('message', JSON.stringify(bad))
  expect(openShownWorktrees).not.toHaveBeenCalled()
  page.emit('message', JSON.stringify({ shown }))
  expect(openShownWorktrees).toHaveBeenCalledExactlyOnceWith(expect.anything(), shown)
  showWorktrees.mockClear()
  page.emit('close')
  expect(showWorktrees).toHaveBeenCalledExactlyOnceWith((openShownWorktrees.mock.calls as unknown[][])[0][0], [])
})

it('ends the socket of a client that does not read, and keeps the others', async () => {
  const stalled = open(false)
  const page = open()
  const events = MAX_UNSENT_BYTES / EVENT_BYTES
  for (let i = 0; i < 3 * events; i++) {
    broadcastChange('ui-state:changed')
    await Promise.resolve() // The sent event is counted off.
    await Promise.resolve()
  }
  expect(stalled.sent.length).toBeLessThan(2 * events)
  expect(page.sent).toHaveLength(3 * events)
  page.emit('close')
})

it('sends what a page missed since it asked for its data, each event one time', () => {
  vi.advanceTimersByTime(REMEMBER_MS + 1)
  emitRefresh('tasks')
  vi.advanceTimersByTime(1000)
  emitRefresh('git', [{ project: 'a' }])
  emitRefresh('sessions')
  emitRefresh('git', [{ project: 'a' }])
  const page = open()
  page.emit('message', 'no JSON')
  expect(page.sent).toEqual([])
  page.emit('message', JSON.stringify({ missedMs: 500 }))
  expect(page.sent).toEqual([
    { event: 'refresh', data: 'sessions' },
    { event: 'refresh:scoped', data: JSON.stringify({ channel: 'git', scopes: [{ project: 'a' }] }) },
  ])
  page.emit('close')
})

it('forgets old events, and keeps only the last attention snapshot', () => {
  vi.advanceTimersByTime(10 * REMEMBER_MS) // The clock starts again for each test.
  emitRefresh('old')
  vi.advanceTimersByTime(REMEMBER_MS + 1)
  const snapshot = (count: number) => ({ needsYou: [], ready: [], recentDone: [], recent: [], badgesByProject: {}, badgesBySession: {}, global: { count, color: null } }) as unknown as Parameters<typeof broadcastAttention>[0]
  broadcastAttention(snapshot(1))
  broadcastAttention(snapshot(2))
  const page = open()
  page.emit('message', JSON.stringify({ missedMs: 10 * REMEMBER_MS }))
  expect(page.sent.map(({ event }) => event)).toEqual(['attention'])
  expect(JSON.parse(page.sent[0].data).global.count).toBe(2)
  page.emit('close')
})
