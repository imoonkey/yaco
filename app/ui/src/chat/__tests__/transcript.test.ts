import { describe, expect, it } from 'vitest'
import {
  mergeNewer, mergeOlder, openMessages, toBlocks, toolGroupLabel, visibleTail,
  type ChatItem, type ChatPage, type SentMessage, type ToolAction, type ToolCall,
} from '../transcript'

const user = (offset: number, text = `u${offset}`): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'user', text })
const tool = (offset: number, callId: string, action: ToolAction = 'run', summary = callId): ChatItem =>
  ({ key: `${offset}:0`, ts: null, kind: 'tool', callId, action, name: 'T', summary, input: '' })
const result = (offset: number, callId: string, isError = false): ChatItem =>
  ({ key: `${offset}:0`, ts: null, kind: 'tool_result', callId, text: 'out', isError })
const page = (start: number, end: number, items: ChatItem[], logId: string | null = 'log'): ChatPage => ({ logId, start, end, items })

describe('page merge', () => {
  const held = page(100, 200, [user(100)])

  it('appends a page that continues the one held', () => {
    expect(mergeNewer(held, page(200, 300, [user(200)]))).toEqual(page(100, 300, [user(100), user(200)]))
  })
  it('keeps the same object for an empty poll, so nothing draws again', () => {
    expect(mergeNewer(held, page(200, 200, []))).toBe(held)
  })
  it.each([
    ['another log', page(200, 300, [user(200)], 'other')],
    ['a tail page after a long gap', page(900, 950, [user(900)])],
    ['a truncated log', page(0, 50, [user(0)])],
    ['the first page', page(0, 50, [user(0)])],
  ])('replaces what is held with %s', (_name, next) => {
    expect(mergeNewer(held, next)).toBe(next)
  })
  it('replaces the empty page of a session whose log now exists', () => {
    expect(mergeNewer(page(0, 0, [], null), page(0, 50, [user(0)]))).toEqual(page(0, 50, [user(0)]))
  })
  it('puts an older page in front', () => {
    expect(mergeOlder(held, page(20, 100, [user(20)]))).toEqual(page(20, 200, [user(20), user(100)]))
  })
  it('refuses an older page that does not join', () => {
    expect(mergeOlder(held, page(20, 90, []))).toBeNull()
    expect(mergeOlder(held, page(20, 100, [], 'other'))).toBeNull()
  })
})

describe('tool groups', () => {
  it('makes one block of consecutive calls and pairs results by id', () => {
    const blocks = toBlocks([user(1), tool(2, 'a'), result(3, 'a'), tool(4, 'b'), user(5), result(6, 'b', true), tool(7, 'c')])
    expect(blocks.map(b => b.kind)).toEqual(['message', 'tools', 'message', 'tools'])
    const calls = blocks.flatMap(b => (b.kind === 'tools' ? b.calls : []))
    expect(calls.map(c => [c.tool.callId, c.result?.isError])).toEqual([['a', false], ['b', true], ['c', undefined]])
  })
  it('drops a result whose call is not loaded, and does not split a group on it', () => {
    expect(toBlocks([result(1, 'gone')])).toEqual([])
    expect(toBlocks([tool(1, 'a'), result(2, 'gone'), tool(3, 'b')])).toHaveLength(1)
  })
  it('labels a group by what its calls did', () => {
    const calls = (...tools: [ToolAction, string][]): ToolCall[] =>
      tools.map(([action, summary], i) => ({ tool: tool(i, `c${i}`, action, summary) as ToolCall['tool'] }))
    expect(toolGroupLabel(calls(['run', 'ls']))).toBe('Ran 1 command')
    expect(toolGroupLabel(calls(['edit', 'a.ts'], ['run', 'x'], ['edit', 'a.ts'], ['edit', 'b.ts, c.ts'], ['run', 'y'])))
      .toBe('Ran 2 commands, edited 3 files')
    expect(toolGroupLabel(calls(['read', 'x'], ['other', 'y']))).toBe('Looked up 1 item, used 1 tool')
  })
})

describe('sent messages', () => {
  const sent = (id: number, text: string, after = 100, logId: string | null = 'log'): SentMessage =>
    ({ id, text, state: 'pending', logId, after })
  const ids = (messages: SentMessage[]) => messages.map(m => m.id)

  it('settles a message on a newer user item with the same text, whitespace aside', () => {
    expect(ids(openMessages([sent(1, ' run\n the  tests ')], page(0, 200, [user(100, 'run the tests')])))).toEqual([])
  })
  it('does not settle on an item that was there before the send, or on other text', () => {
    expect(ids(openMessages([sent(1, 'go')], page(0, 200, [user(50, 'go'), user(120, 'stop')])))).toEqual([1])
  })
  it('settles one message for each logged item', () => {
    expect(ids(openMessages([sent(1, 'go'), sent(2, 'go')], page(0, 200, [user(120, 'go')])))).toEqual([2])
  })
  it('drops all messages when the log changes', () => {
    expect(ids(openMessages([sent(1, '/clear')], page(0, 10, [], 'next')))).toEqual([])
  })
})

describe('frozen tail', () => {
  const open: SentMessage[] = [{ id: 1, text: 'x', state: 'pending', logId: 'log', after: 200 }]
  const now = page(100, 300, [user(100), user(200)])

  it('hides what arrived after the freeze and says so', () => {
    expect(visibleTail(now, [], { logId: 'log', end: 200, open }))
      .toEqual({ items: [user(100)], open, frozen: true, hasNew: true })
  })
  it('has nothing new while the log does not grow', () => {
    expect(visibleTail(now, [], { logId: 'log', end: 300, open }).hasNew).toBe(false)
  })
  it.each([['another log', 'old', 200], ['content that was replaced', 'log', 50]])('ends with %s', (_name, logId, end) => {
    expect(visibleTail(now, open, { logId, end, open: [] })).toEqual({ items: now.items, open, frozen: false, hasNew: false })
  })
})
