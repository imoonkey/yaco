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
  return { needsYou, ready, recent: [], badgesByProject: {}, badgesBySession: {}, global: { count: 0, color: null }, hidden: [], withParent: [] }
}

describe('PushQueue', () => {
  const deliver = vi.fn(async (_item: AttentionItem, _shownOn: ReadonlySet<string>) => {})
  /** What a fresh read of the disk gives when the delay ends; by default the last snapshot. */
  let current: AttentionSnapshot
  let readSnapshot: () => Promise<AttentionSnapshot>
  let queue: PushQueue
  const show = (next: AttentionSnapshot) => { current = next; queue.onSnapshot(next) }
  beforeEach(() => {
    vi.useFakeTimers()
    deliver.mockClear()
    readSnapshot = async () => current
    queue = new PushQueue(() => readSnapshot(), deliver)
  })
  afterEach(() => { queue.stop(); vi.useRealTimers() })

  it('delivers an item whose session gets another name in the delay, not to a device that has shown it', async () => {
    show(snapshot([item('session_blocked')]))
    queue.markShown('phone', [item('session_blocked').generation])
    const renamed = item('session_blocked', { generation: 'session_blocked:proj::two:t1', interrupt: false })
    queue.rename(item('session_blocked').generation, renamed.generation)
    show(snapshot([renamed]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver.mock.calls).toEqual([[renamed, new Set(['phone'])]])
  })

  it('sends one push when the session gets another name during the delivery', async () => {
    let sent = () => {}
    deliver.mockImplementationOnce(() => new Promise<void>(resolve => { sent = resolve }))
    show(snapshot([item('session_blocked')]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    const renamed = item('session_blocked', { generation: 'session_blocked:proj::two:t1', interrupt: false })
    queue.rename(item('session_blocked').generation, renamed.generation)
    show(snapshot([renamed]))
    sent()
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('delivers a blocked and an idle interrupt after the delay, and not before', async () => {
    const blocked = item('session_blocked')
    const idle = item('session_idle', { group: 'ready' })
    show(snapshot([blocked], [idle]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS - 1)
    expect(deliver).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(deliver.mock.calls.map(([i]) => i.generation)).toEqual([blocked.generation, idle.generation])
  })

  it('delivers a generation once, however many snapshots show it', async () => {
    show(snapshot([item('session_blocked')]))
    show(snapshot([item('session_blocked')]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    show(snapshot([item('session_blocked', { interrupt: false })]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('ignores items that are not an interrupt, and crash and task items', async () => {
    show(snapshot(
      [item('session_blocked', { interrupt: false }), item('session_crashed'), item('task_blocked')],
      [item('task_done')],
    ))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver).not.toHaveBeenCalled()
  })

  it('drops an item that was answered or read during the delay', async () => {
    show(snapshot([item('session_blocked')]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS - 1)
    show(snapshot([]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver).not.toHaveBeenCalled()
  })

  it.each([1_000, PUSH_DELAY_MS * 2])('a question that a permission hides for %d ms is delivered when it is back', async (hidden) => {
    const question = item('session_blocked')
    show(snapshot([question]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS - 500)
    // With no item of the permission: the user can dismiss that one.
    show({ ...snapshot([]), hidden: [question.generation] })
    await vi.advanceTimersByTimeAsync(hidden)
    expect(deliver).not.toHaveBeenCalled()
    show(snapshot([{ ...question, interrupt: false }]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS * 2)
    expect(deliver.mock.calls.map(([i]) => i.generation)).toEqual([question.generation])
  })

  it('delivers the newest text of the item', async () => {
    show(snapshot([item('session_blocked')]))
    show(snapshot([item('session_blocked', { interrupt: false, message: 'second' })]))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver.mock.calls[0][0].message).toBe('second')
  })

  it('names the devices that have shown the item', async () => {
    const blocked = item('session_blocked')
    show(snapshot([blocked]))
    queue.markShown('laptop', [blocked.generation, 'unknown'])
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect([...deliver.mock.calls[0][1]]).toEqual(['laptop'])
  })

  it('sends nothing to any device for an answer that the user has seen, but still a block and a usage limit', async () => {
    const seen = item('session_idle', { group: 'ready' })
    const waits = [item('session_blocked'), item('session_limit')]
    show(snapshot(waits, [seen]))
    queue.markSeen([seen, ...waits].map(({ generation }) => generation).concat('unknown'))
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver.mock.calls.map(([i]) => i.type)).toEqual(['session_blocked', 'session_limit'])
  })

  it('checks the disk at the end: an answer that the engine has not projected yet stops the push', async () => {
    show(snapshot([item('session_blocked')]))
    readSnapshot = async () => snapshot([])
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver).not.toHaveBeenCalled()
  })

  it('an older read at the end of one item does not cancel a newer item', async () => {
    const first = item('session_blocked')
    const second = item('session_idle', { group: 'ready' })
    show(snapshot([first]))
    let finishRead = () => {}
    readSnapshot = () => new Promise((resolve) => { finishRead = () => resolve(snapshot([first])) })
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    show(snapshot([first], [second]))
    finishRead()
    readSnapshot = async () => current
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    expect(deliver.mock.calls.map(([i]) => i.generation)).toEqual([first.generation, second.generation])
  })

  it('accepts a report until the message goes out', async () => {
    const blocked = item('session_blocked')
    show(snapshot([blocked]))
    let finishRead = () => {}
    readSnapshot = () => new Promise((resolve) => { finishRead = () => resolve(current) })
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS)
    queue.markShown('laptop', [blocked.generation])
    finishRead()
    await vi.advanceTimersByTimeAsync(0)
    expect([...deliver.mock.calls[0][1]]).toEqual(['laptop'])
  })
})
