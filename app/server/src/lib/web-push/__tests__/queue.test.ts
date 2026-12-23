import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttentionItem, AttentionSnapshot, AttentionType } from '../../attention-projection'
import { PUSH_DELAY_MS, PushQueue } from '../queue'

function item(type: AttentionType, overrides: Partial<AttentionItem> = {}): AttentionItem {
  const task = type.startsWith('task')
  return {
    generation: `${type}:proj::one:t1`,
    type,
    tier: 'action',
    group: 'needs-you',
    subject: task
      ? { kind: 'task', project: 'proj', taskId: 'one', sessionNames: [] }
      : { kind: 'session', project: 'proj', sessionName: 'one' },
    title: 'Needs approval',
    message: 'first',
    tsMs: 1,
    count: 1,
    interrupt: true,
    ...overrides,
  }
}

function snapshot(needsYou: AttentionItem[], ready: AttentionItem[] = []): AttentionSnapshot {
  return { needsYou, ready, recent: [], badgesByProject: {}, badgesBySession: {}, global: { count: 0, color: null } }
}

describe('PushQueue', () => {
  const deliver = vi.fn()
  let queue: PushQueue
  beforeEach(() => { vi.useFakeTimers(); deliver.mockReset(); queue = new PushQueue(deliver) })
  afterEach(() => { queue.stop(); vi.useRealTimers() })

  it('delivers a blocked and an idle interrupt after the delay, and not before', () => {
    const blocked = item('session_blocked')
    const idle = item('session_idle', { group: 'ready' })
    queue.onSnapshot(snapshot([blocked], [idle]))
    vi.advanceTimersByTime(PUSH_DELAY_MS - 1)
    expect(deliver).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(deliver.mock.calls.map(([i]) => i.generation)).toEqual([blocked.generation, idle.generation])
  })

  it('delivers a generation once, however many snapshots show it', () => {
    queue.onSnapshot(snapshot([item('session_blocked')]))
    queue.onSnapshot(snapshot([item('session_blocked')]))
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    queue.onSnapshot(snapshot([item('session_blocked', { interrupt: false })]))
    vi.advanceTimersByTime(PUSH_DELAY_MS * 2)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('ignores items that are not an interrupt, and crash and task items', () => {
    queue.onSnapshot(snapshot(
      [item('session_blocked', { interrupt: false }), item('session_crashed'), item('task_blocked')],
      [item('task_done')],
    ))
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(deliver).not.toHaveBeenCalled()
  })

  it('drops an item that was answered or read during the delay', () => {
    queue.onSnapshot(snapshot([item('session_blocked')]))
    vi.advanceTimersByTime(PUSH_DELAY_MS - 1)
    queue.onSnapshot(snapshot([]))
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(deliver).not.toHaveBeenCalled()
  })

  it('delivers the newest text of the item', () => {
    queue.onSnapshot(snapshot([item('session_blocked')]))
    queue.onSnapshot(snapshot([item('session_blocked', { interrupt: false, message: 'second' })]))
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(deliver.mock.calls[0][0].message).toBe('second')
  })

  it('names the devices that have shown the item', () => {
    const blocked = item('session_blocked')
    queue.onSnapshot(snapshot([blocked]))
    queue.markShown('laptop', [blocked.generation, 'unknown'])
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect([...deliver.mock.calls[0][1]]).toEqual(['laptop'])
  })
})
