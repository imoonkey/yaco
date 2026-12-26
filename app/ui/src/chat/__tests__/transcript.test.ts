import { describe, expect, it } from 'vitest'
import { blocksIn, NEWEST, openQuestion, spanAround, textAboveChoices,
  callsOf, isAnswered, lastEvent, liveItems, mergeNewer, openTurnStart, mergeOlder, toBlocks, toolGroupLabel, isCommandText, unsettled, visibleItems, visibleTail,
  type ChatItem, type ChatPage, type SentMessage, type Span, type ToolAction, type ToolCall, type Transcript,
} from '../transcript'

const user = (offset: number, text = `u${offset}`): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'user', text })
const tool = (offset: number, callId: string, action: ToolAction = 'run', summary = callId): ChatItem =>
  ({ key: `${offset}:0`, ts: null, kind: 'tool', callId, action, name: 'T', summary, input: '' })
const result = (offset: number, callId: string, isError = false): ChatItem =>
  ({ key: `${offset}:0`, ts: null, kind: 'tool_result', callId, text: 'out', isError })
const interrupted = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'interrupted' })
const info = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'info', text: 'i' })
const turnEnd = (offset: number, durationMs = 60_000): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'turn_end', durationMs })
const page = (start: number, end: number, items: ChatItem[], logId: string | null = 'log'): ChatPage => ({ logId, start, end, items, context: {} })

const held = (...args: Parameters<typeof page>): Transcript => ({ ...page(...args), epoch: 7 })

/** `item` as a record where the conversation goes on, after a branch that starts at `from`. */
const leaving = (from: number, item: ChatItem): ChatItem => ({ ...item, leaves: from })
const reply = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'assistant', text: `a${offset}` })
const branch = (offset: number, from: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'branch', leaves: from })
const offsets = (items: ChatItem[]) => items.map(item => Number.parseInt(item.key, 10))

describe('live items', () => {
  const first = [user(0), reply(10)]
  it.each<[string, ChatItem[], number[]]>([
    ['a prompt that was corrected', [user(20), leaving(20, user(30)), reply(40)], [0, 10, 30, 40]],
    ['a rewind of several turns', [user(20), reply(30), tool(50, 'c'), result(60, 'c'), interrupted(70), leaving(20, user(80)), reply(90)], [0, 10, 80, 90]],
    ['a branch inside a branch', [user(20), user(30), leaving(30, user(40)), leaving(20, user(50))], [0, 10, 50]],
    ['a branch whose next record draws nothing', [user(20), reply(30), branch(40, 20), user(50)], [0, 10, 50]],
    ['nothing without a branch', [user(20), user(30)], [0, 10, 20, 30]],
  ])('drop %s', (_name, items, live) => {
    expect(offsets(liveItems([...first, ...items]))).toEqual(live)
  })
  it('never show a part of a left branch, whatever pages are read', () => {
    const all = [...first, user(20), reply(30), user(40), leaving(20, user(50)), reply(60)]
    for (let from = all.length - 1; from >= 0; from--) {
      const shown = offsets(liveItems(all.slice(from)))
      if (from <= 5) expect(shown.filter(offset => offset >= 20 && offset < 50), `from ${from}`).toEqual([])
    }
  })
  it('show what a command of the session itself did, and not the command', () => {
    const notice = (offset: number, text: string): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'notice', text })
    expect(offsets(liveItems([user(20, '/rename x'), notice(30, 'Session renamed to: x'), user(40, '/model'), notice(50, 'Set model to Opus')]))).toEqual([30, 50])
    expect(offsets(liveItems([user(20, '/model'), notice(30, 'Kept model as `Haiku 5.5`'), reply(40)]))).toEqual([40])
    expect(offsets(liveItems([user(20, '/model'), notice(30, 'Background command "x" completed')]))).toEqual([20, 30])
    const frozen = { end: 20, sent: [], preview: null }
    expect(visibleTail(page(0, 40, [reply(10), user(20, '/model'), notice(30, 'Kept model as `Haiku 5.5`')]), [], null, frozen).hasNew).toBe(false)
    expect(offsets(liveItems([user(20, '/model'), reply(30), user(40, '/compact'), notice(50, 'Compacted'), user(60, '/rename x')]))).toEqual([20, 30, 40, 50, 60])
  })
  it('answers of a dialog take the options of their question with them', () => {
    const asked = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'assistant', asks: 'q', text: 'Where?\n\n1) File — by hand\n2) Table\n\nWhich months?\n\n1) All' })
    const answer = (offset: number, text: string, n = 0): ChatItem => ({ key: `${offset}:${n}`, ts: null, kind: 'info', text, answers: ['q'] })
    const rows = (items: ChatItem[]) => toBlocks(items).map(block => (block.kind === 'message' ? [block.item.kind, block.question] : [block.kind]))
    const done: ChatItem = { key: '30:1', ts: null, kind: 'tool_result', callId: 'q', text: '', isError: false }
    expect(rows([user(10), asked(20), done, answer(30, 'Where? → Table'), answer(30, 'Which months? → All', 2)])).toEqual([
      ['user', undefined], ['info', { title: 'Where?', answer: 'Table', options: '1) File — by hand\n2) Table' }], ['info', { title: 'Which months?', answer: 'All', options: '1) All' }],
    ])
    expect(rows([asked(20)])).toEqual([['assistant', undefined]])
    for (const only of ['Where? → Table', 'Which months? → All']) expect(rows([asked(20), done, answer(30, only)])).toEqual([['assistant', undefined], ['info', undefined]])
    const inside: ChatItem = { ...asked(20), text: 'Which months count?\n\n1) All\n\ncount?\n\n1) Yes' } as ChatItem
    expect(rows([inside, done, answer(30, 'Which months count? → All'), answer(30, 'count? → Yes', 2)]).map(([, question]) => (question as { options: string }).options)).toEqual(['1) All', '1) Yes'])
    expect(rows([asked(20), done, answer(30, 'Refused: not now')])).toEqual([['assistant', undefined], ['info', undefined]])
  })
  it('do not settle less: a message that was taken back has arrived, and the one after it waits', () => {
    const sentAt = (id: number, text: string, at: number): SentMessage => ({ id, text, state: 'pending', queued: false, logId: 'log', after: at })
    const now = page(0, 50, [...first, user(20, 'helo'), leaving(20, user(30, 'hello'))])
    expect(unsettled([sentAt(1, 'helo', 20), sentAt(2, 'hello', 25)], now)).toEqual([])
    const same = page(0, 30, [...first, user(20, 'hi')])
    expect(unsettled([sentAt(1, 'hi', 20), sentAt(2, 'hi', 25)], same).map(m => m.id)).toEqual([2])
  })
  it('do not change under a reader after a freeze', () => {
    const now = page(0, 50, [...first, user(20), reply(30), leaving(20, user(40))])
    const read = { items: visibleItems(now.items, 40), ...visibleTail(now, [], null, { end: 40, sent: [], preview: null }) }
    expect(offsets(read.items)).toEqual([0, 10, 20, 30])
    expect(read.hasNew).toBe(true)
    expect(offsets(visibleItems(now.items, undefined))).toEqual([0, 10, 40])
  })
  it('have nothing new for a branch alone, and it is no event', () => {
    const now = page(0, 50, [...first, user(20), branch(30, 20)])
    expect(visibleTail(now, [], null, { end: 30, sent: [], preview: null }).hasNew).toBe(false)
    expect(lastEvent(now)?.key).toBe('20:0')
  })
})
const NONE: ReadonlySet<string> = new Set()

describe('page merge', () => {
  const now = held(100, 200, [user(100)])

  it('appends a page that continues the one held', () => {
    expect(mergeNewer(now, page(200, 300, [user(200)]))).toEqual(held(100, 300, [user(100), user(200)]))
  })
  it('keeps the same object for an empty poll, so nothing draws again', () => {
    expect(mergeNewer(now, page(200, 200, []))).toBe(now)
  })
  it.each([
    ['another log', page(200, 300, [user(200)], 'other')],
    ['a tail page after a long gap', page(900, 950, [user(900)])],
    ['a truncated log', page(0, 50, [user(0)])],
  ])('replaces what is held with %s, in a new epoch', (_name, next) => {
    expect(mergeNewer(now, next)).toEqual({ ...next, epoch: 8 })
  })
  it('replaces the empty page of a session whose log now exists', () => {
    expect(mergeNewer(held(0, 0, [], null), page(0, 50, [user(0)]))).toEqual({ ...page(0, 50, [user(0)]), epoch: 8 })
  })
  it('puts what a page changes in the context over what is known', () => {
    const tokens = { used: 100_000, window: 1_000_000, left: 90 }
    const known = { ...now, context: { model: 'Opus 5.6', effort: 'medium', tokens } }
    const next = (context: ChatPage['context']) => mergeNewer(known, { ...page(200, 300, []), context }).context
    expect(next({})).toEqual(known.context)
    expect(next({ tokens: null })).toEqual({ model: 'Opus 5.6', effort: 'medium', tokens: null })
    expect(next({ model: 'Fable 5.2', effort: null })).toEqual({ model: 'Fable 5.2', effort: null, tokens })
    expect(mergeNewer(known, page(900, 950, [])).context).toEqual({})
    expect(mergeOlder(known, { ...page(20, 100, []), context: { model: 'old', tokens: null } })!.context).toEqual(known.context)
  })
  it('takes a change of the branch without a new record, and is the same object without one', () => {
    const known = { ...now, context: { place: { path: '/a', branch: 'one' } } }
    const same = { ...page(200, 200, []), context: { place: { path: '/a', branch: 'one' } } }
    expect(mergeNewer(known, same)).toBe(known)
    const next = mergeNewer(known, { ...same, context: { place: { path: '/a', branch: 'two' } } })
    expect(next).toEqual({ ...known, context: { place: { path: '/a', branch: 'two' } } })
    expect(next.items).toBe(known.items)
  })
  it('does not take the mode of another process, and keeps the rest', () => {
    const mode = { text: 'plan mode on', tone: 'plan' as const }
    const known = { ...now, context: { process: 'one', model: 'm', mode } }
    const poll = (process: string) => mergeNewer(known, { ...page(200, 200, []), context: { process } })
    expect(poll('one').context.mode).toEqual(mode)
    expect(poll('two').context).toEqual({ process: 'two', model: 'm', mode: null })
    expect(mergeNewer(poll('two'), { ...page(200, 200, []), context: { process: 'two' } }).context.mode).toBeNull()
  })
  it('puts an older page in front', () => {
    expect(mergeOlder(now, page(20, 100, [user(20)]))).toEqual(held(20, 200, [user(20), user(100)]))
  })
  it('an older page changes no row below it: none comes in and none goes', () => {
    const done: ChatItem = { key: '110:0', ts: null, kind: 'notice', text: 'Agent "Look" finished', finished: 's' }
    const now = held(100, 200, [reply(100), done, user(120), reply(130), turnEnd(140), tool(150, 'b'), reply(160), turnEnd(170)])
    const start: ChatItem = { key: '30:0', ts: null, kind: 'subagent', callId: 's', name: 'Look' }
    const drawn = (items: ChatItem[]) => toBlocks(items).map(({ key }) => key)
    const joined = mergeOlder(now, page(20, 100, [user(20), start, tool(40, 'a')]))!
    expect(drawn(joined.items)).toEqual(['20:0', '30:0', '40:0', ...drawn(now.items)])
    const again = mergeOlder(joined, page(0, 20, [tool(1, 'c')]))!
    expect(again.items.slice(1)).toEqual(joined.items)
    expect(again.items.slice(1).every((item, i) => item === joined.items[i])).toBe(true)
  })
  it('refuses an older page that does not join', () => {
    expect(mergeOlder(now, page(20, 90, []))).toBeNull()
    expect(mergeOlder(now, page(20, 100, [], 'other'))).toBeNull()
  })
})

describe('tool groups', () => {
  it('makes one block of consecutive calls and pairs results by id', () => {
    const blocks = toBlocks([user(1), tool(2, 'a'), result(3, 'a'), tool(4, 'b'), user(5), result(6, 'b', true), tool(7, 'c')])
    expect(blocks.map(b => b.kind)).toEqual(['message', 'tools', 'message', 'tools'])
    const calls = blocks.flatMap(b => (b.kind === 'tools' ? callsOf(b.steps) : []))
    expect(calls.map(c => [c.tool.callId, c.result?.isError])).toEqual([['a', false], ['b', true], ['c', undefined]])
  })
  it('drops a result whose call is not loaded, and does not split a group on it', () => {
    expect(toBlocks([result(1, 'gone')])).toEqual([])
    expect(toBlocks([tool(1, 'a'), result(2, 'gone'), tool(3, 'b')])).toHaveLength(1)
  })
  it('says that a command in the background started, and not that it ran', () => {
    const started = (offset: number, more = {}) => ({ ...tool(offset, `s${offset}`), isBackground: true, ...more }) as ChatItem
    const label = (...items: ChatItem[]) => { const [block] = toBlocks(items); return block?.kind === 'tools' && toolGroupLabel(block.steps, NONE) }
    expect(label(started(1), result(2, 's1'))).toBe('Started 1 command')
    expect(label(started(1, { isDescribed: true }), result(2, 's1'))).toBe('Started')
    expect(label(tool(1, 'a'), result(2, 'a'), tool(3, 'b'), result(4, 'b'), started(5), result(6, 's5'))).toBe('Ran 2 commands, started 1 command')
  })
  it('labels a group by what its calls did', () => {
    const calls = (...tools: [ToolAction, string][]): ToolCall[] =>
      tools.map(([action, summary], i) => ({
        tool: tool(i, `c${i}`, action, summary) as ToolCall['tool'], result: result(i, `c${i}`) as ToolCall['result'],
      }))
    expect(toolGroupLabel(calls(['run', 'ls']), NONE)).toBe('Ran 1 command')
    expect(toolGroupLabel(calls(['edit', 'a.ts'], ['run', 'x'], ['edit', 'a.ts'], ['run', 'y']), NONE))
      .toBe('Made 2 edits, ran 2 commands')
    expect(toolGroupLabel(calls(['run', 'x'], ['run', 'y'], ['edit', 'a.ts']), NONE)).toBe('Ran 2 commands, made 1 edit')
    expect(toolGroupLabel(calls(['read', 'x'], ['other', 'y']), NONE)).toBe('Looked up 1 item, used 1 tool')
  })
})

describe('a call that runs', () => {
  const label = (running: string[], ...items: ChatItem[]) => {
    const [block] = toBlocks(items)
    return block?.kind === 'tools' ? toolGroupLabel(block.steps, new Set(running)) : null
  }
  it('is said to run, after what is done', () => {
    expect(label(['a'], tool(1, 'a'))).toBe('Running 1 command')
    expect(label(['c'], tool(1, 'a'), result(2, 'a'), tool(3, 'b'), result(4, 'b'), tool(5, 'c'))).toBe('Ran 2 commands, running 1')
    expect(label(['b', 'c'], tool(1, 'a'), result(2, 'a'), tool(3, 'b', 'edit'), tool(4, 'c', 'read'))).toBe('Ran 1 command, making 1 edit, looking up 1 item')
    expect(label(['b'], tool(1, 'a', 'edit'), result(2, 'a'), tool(3, 'b'), tool(4, 'c'))).toBe('Made 1 edit, running 1 command, requested 1 command')
  })
  it('does not run any more when it has a result', () => {
    expect(label(['a'], tool(1, 'a'), result(2, 'a'))).toBe('Ran 1 command')
  })
})

describe('a call with no result', () => {
  const label = (...items: ChatItem[]) => {
    const [block] = toBlocks(items)
    return block?.kind === 'tools' ? toolGroupLabel(block.steps, NONE) : null
  }
  it('is not said to be done', () => {
    expect(label(tool(1, 'a'))).toBe('Requested 1 command')
    expect(label(tool(1, 'a'), result(2, 'a'), tool(3, 'b'), tool(4, 'c', 'edit'))).toBe('Ran 1 command, requested 1 command, requested 1 edit')
    expect(label(tool(1, 'a', 'read'), tool(2, 'b', 'other'))).toBe('Requested 1 item, requested 1 tool')
  })
  it('is not said to be done when it was declined, but is when it ran and failed', () => {
    expect(label(tool(1, 'a'), result(2, 'a', true))).toBe('Requested 1 command')
    expect(label(tool(1, 'a'), { ...result(2, 'a', true), exitCode: 2 } as ChatItem)).toBe('Ran 1 command')
    expect(label(tool(1, 'a', 'edit'), { ...result(2, 'a', true), exitCode: 2 } as ChatItem)).toBe('Requested 1 edit')
  })
  it('was tried when the tool refused it itself, which no user can do', () => {
    const refused = { ...result(2, 'a', true), text: '<tool_use_error>File has not been read yet.</tool_use_error>' } as ChatItem
    expect(label(tool(1, 'a', 'edit'), refused)).toBe('Tried 1 edit')
    expect(label(tool(1, 'a', 'edit'), refused, tool(3, 'b', 'edit'), result(4, 'b'), tool(5, 'c', 'edit'))).toBe('Tried 1 edit, made 1 edit, requested 1 edit')
  })
  it('can still get one after the end of the last finished turn only', () => {
    expect(openTurnStart([user(1), tool(2, 'a')])).toBe(0)
    expect(openTurnStart([tool(2, 'a'), interrupted(3), user(4), tool(5, 'b')])).toBe(3)
    expect(openTurnStart([tool(2, 'a'), interrupted(3), tool(5, 'b'), turnEnd(6)])).toBe(6)
  })
})

describe('thoughts', () => {
  const thought = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'thought', text: 't' })
  it('do not part a run of calls, and count as none', () => {
    const blocks = toBlocks([tool(1, 'a'), result(2, 'a'), thought(3), tool(4, 'b'), result(5, 'b')])
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.kind === 'tools' && [blocks[0]!.steps.length, toolGroupLabel(blocks[0]!.steps, NONE)]).toEqual([3, 'Ran 2 commands'])
  })
  it('alone say what they are', () => {
    const [block] = toBlocks([user(1), thought(2)]).slice(1)
    expect(block!.kind === 'tools' && toolGroupLabel(block!.steps, NONE)).toBe('Thought')
  })
})

describe('the end of a turn', () => {
  const kinds = (...items: ChatItem[]) => toBlocks(items).map(block => (block.kind === 'message' ? block.item.kind : block.kind))
  const says = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'assistant', text: 't' })
  const note = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'notice', text: 'Done' })

  it('is a line above the answer, after the last work of the turn', () => {
    expect(kinds(user(1), says(2), tool(3, 'a'), result(4, 'a'), note(5), says(6), says(7), turnEnd(8, 10_000)))
      .toEqual(['user', 'assistant', 'tools', 'notice', 'turn_end', 'assistant', 'assistant'])
  })
  it('is below a question that the user answered, but above one that is the answer', () => {
    const asks = (offset: number) => ({ ...says(offset), asks: 'q' }) as ChatItem
    const lines = (...items: ChatItem[]) => toBlocks(items).map(({ key }) => Number.parseInt(key, 10))
    expect(lines(user(1), tool(2, 'a'), says(3), asks(4), result(5, 'q'), info(6), says(7), says(8), turnEnd(9))).toEqual([1, 2, 3, 4, 6, 9, 7, 8])
    expect(lines(user(1), tool(2, 'a'), says(3), asks(4), result(5, 'q'), turnEnd(6))).toEqual([1, 2, 6, 3, 4])
  })
  it('is the last line when the turn has no answer', () => {
    expect(kinds(user(1), says(2), tool(3, 'a'), result(4, 'a'), turnEnd(5, 10_000))).toEqual(['user', 'assistant', 'tools', 'turn_end'])
  })
  it('has no line without tools, also after a turn that had some, and none below 10 s', () => {
    expect(kinds(user(1), says(2), turnEnd(3, 10_000))).toEqual(['user', 'assistant'])
    expect(kinds(tool(1, 'a'), interrupted(2), user(3), says(4), turnEnd(5, 10_000))).toEqual(['tools', 'interrupted', 'user', 'assistant'])
    expect(kinds(user(1), tool(2, 'a'), says(3), turnEnd(4, 9_999))).toEqual(['user', 'tools', 'assistant'])
  })
})

describe('the notice that a subagent finished', () => {
  const start: ChatItem = { key: '1:0', ts: null, kind: 'subagent', callId: 's', name: 'Look' }
  const done: ChatItem = { key: '5:0', ts: null, kind: 'notice', text: 'Agent "Look" finished', finished: 's' }
  it('is not drawn below its row, but is when the row is not loaded', () => {
    expect(toBlocks([start, done]).map(({ key }) => key)).toEqual(['1:0'])
    expect(toBlocks([done]).map(({ key }) => key)).toEqual(['5:0'])
  })
})

describe('the sizes of a compaction', () => {
  const sizes: ChatItem = { key: '1:0', ts: null, kind: 'compact_sizes', before: 260_178, after: 18_958 }
  const compacted = (offset: number): ChatItem => ({ key: `${offset}:0`, ts: null, kind: 'notice', text: 'Conversation compacted' })
  const texts = (...items: ChatItem[]) => toBlocks(items).map(block => (block.kind === 'message' && 'text' in block.item ? block.item.text : ''))
  it('are in its line, also below the command, and in no other line', () => {
    expect(texts(sizes, user(2, '/compact'), compacted(3), compacted(4)))
      .toEqual(['/compact', 'Conversation compacted · 260k → 19k tokens', 'Conversation compacted'])
  })
  it('are no event, and nothing new for a reader', () => {
    expect(lastEvent(page(0, 9, [user(1), sizes]))?.kind).toBe('user')
  })
})

describe('the last event', () => {
  it('is not a line beside the conversation, nor the end of the turn', () => {
    expect(lastEvent(page(0, 9, [user(1), interrupted(2), info(3), turnEnd(4)]))?.kind).toBe('interrupted')
    expect(lastEvent(page(0, 9, [info(3)]))).toBeUndefined()
  })
})

describe('sent messages', () => {
  const sent = (id: number, text: string, after = 100, logId: string | null = 'log'): SentMessage =>
    ({ id, text, state: 'pending', queued: false, logId, after })
  const ids = (messages: SentMessage[]) => messages.map(m => m.id)

  it('settles a message on a newer user item with the same text, whitespace aside', () => {
    expect(ids(unsettled([sent(1, ' run\n the  tests ')], page(0, 200, [user(100, 'run the tests')])))).toEqual([])
  })
  it('reads no text of the records before the message: a long chat has thousands', () => {
    const old = Object.defineProperty(user(50), 'text', { get: () => { throw new Error('read') } })
    expect(unsettled([sent(1, 'go')], page(0, 200, [old, user(100, 'go')]))).toEqual([])
    const none: SentMessage[] = []
    expect(unsettled(none, page(0, 200, [Object.defineProperty(user(50), 'key', { get: () => { throw new Error('read') } })]))).toBe(none)
  })
  it('knows a command from a path', () => {
    const texts = ['/usage', '/model opus', '/plugin:run now', '!ls', '/home/x is wrong', '/tmp/a.txt', '/ or', 'use /usage']
    expect(texts.filter(isCommandText)).toEqual(['/usage', '/model opus', '/plugin:run now', '!ls'])
  })
  it('settles a shell command on its record, or on its call in Codex', () => {
    const run = { key: '100:0', ts: null, kind: 'tool', callId: 'c', action: 'run', name: 'exec', summary: 'ls -la', input: 'ls -la' } as ChatItem
    expect(unsettled([sent(1, '!ls -la')], page(0, 200, [user(100, '! ls -la')]))).toEqual([])
    expect(unsettled([sent(1, '!ls -la')], page(0, 200, [run]))).toEqual([])
    expect(ids(unsettled([sent(1, '!pwd'), sent(2, 'ls -la'), sent(3, '!ls')], page(0, 200, [run])))).toEqual([1, 2, 3])
    expect(ids(unsettled([sent(1, '!ls -la'), sent(2, '!ls -la')], page(0, 200, [run])))).toEqual([2])
  })
  it('settles a command that Claude does not know on what it says', () => {
    const info = { key: '100:0', ts: null, kind: 'info', text: 'Unknown command: /nosuch. Did you mean /side?' } as ChatItem
    expect(unsettled([sent(1, '/nosuch now')], page(0, 200, [info]))).toEqual([])
    expect(ids(unsettled([sent(1, '/other')], page(0, 200, [info])))).toEqual([1])
  })
  it('does not settle on an item that was there before the send, or on other text', () => {
    const waiting = [sent(1, 'go')]
    expect(unsettled(waiting, page(0, 200, [user(50, 'go'), user(120, 'stop')]))).toBe(waiting)
  })
  it('settles a pasted mark on the agent item that it became, but no message on the text of an agent', () => {
    const agent: ChatItem = { key: '120:0', ts: null, kind: 'agent', from: 'w-1', text: 'go' }
    const mark = '<yaco-message from="w-1">\ngo\n</yaco-message>'
    expect(unsettled([sent(1, mark)], page(0, 200, [agent]))).toEqual([])
    const two = page(0, 200, [agent, { ...agent, key: '120:1' }])
    expect(unsettled([sent(1, `${mark}\n${mark}`)], two)).toEqual([])
    expect(unsettled([sent(1, mark), sent(2, mark)], two)).toEqual([])
    const quoting = { ...agent, text: '</yaco-message>' }
    expect(unsettled([sent(1, mark.replace('go', '<\\/yaco-message>'))], page(0, 200, [quoting]))).toEqual([])
    expect(ids(unsettled([sent(1, 'Show <\\/yaco-message>')], page(0, 200, [user(120, 'Show </yaco-message>')])))).toEqual([1])
    expect(ids(unsettled([sent(1, 'go')], page(0, 200, [agent])))).toEqual([1])
  })
  it('uses each logged item once, also when the same items are read again', () => {
    const now = page(0, 200, [user(120, 'go')])
    const second = unsettled([sent(1, 'go'), sent(2, 'go')], now)
    expect(ids(second)).toEqual([2])
    expect(ids(unsettled([...second, sent(3, 'other')], now))).toEqual([2, 3])
    expect(ids(unsettled(second, page(0, 300, [user(120, 'go'), user(200, 'go')])))).toEqual([])
  })
  it('does not match before the log is read back to where the message was sent', () => {
    const waiting = [sent(1, 'go'), sent(2, 'go')]
    const newest = page(500, 600, [user(510, 'go')])
    expect(unsettled(waiting, newest)).toBe(waiting)
    expect(ids(unsettled(waiting, page(0, 600, [user(100, 'go'), user(510, 'go')])))).toEqual([])
    // The second is covered, but its record can be that of the first.
    const apart = [sent(1, 'go', 100), sent(2, 'go', 500)]
    expect(unsettled(apart, newest)).toBe(apart)
    expect(ids(unsettled(apart, page(0, 600, [user(510, 'go')])))).toEqual([2])
    const given = waiting.map(m => ({ ...m, state: 'unconfirmed' as const }))
    expect(ids(unsettled(given, newest))).toEqual([2])
  })
  it('settles all messages that the agent took as one', () => {
    const waiting = [sent(1, '/compact'), sent(2, 'one'), sent(3, 'two\nlines'), sent(4, 'three', 250)]
    const log = page(0, 300, [user(200, 'one\ntwo\nlines')])
    expect(ids(unsettled(waiting, log))).toEqual([4])
    // Not a record from before the last of them, and not one with a message left out.
    expect(ids(unsettled([sent(1, 'one'), sent(2, 'two\nlines', 250)], log))).toEqual([1, 2])
    expect(ids(unsettled([sent(1, 'one'), sent(2, 'x'), sent(3, 'two\nlines')], log))).toEqual([1, 2, 3])
  })
  it('settles a message with images on a record with as many marks', () => {
    const photo = (id: number, text: string, count = 1) => ({ ...sent(id, text), images: Array<string>(count).fill('x.png') })
    const log = (text: string) => page(0, 300, [user(200, text)])
    expect(ids(unsettled([photo(1, 'look', 2)], log('look [Image #3] [Image #4]')))).toEqual([])
    expect(ids(unsettled([photo(1, '')], log(' [Image #1]')))).toEqual([])
    expect(ids(unsettled([photo(1, '')], log('other')))).toEqual([1])
    // Another client sent the words alone.
    expect(ids(unsettled([photo(1, 'look')], log('look')))).toEqual([1])
    expect(ids(unsettled([sent(1, 'look')], log('look [Image #1]')))).toEqual([1])
    // A path at the start is no command, which any record settles.
    expect(ids(unsettled([photo(1, '/tmp/a is the original')], log('other')))).toEqual([1])
    // What waited, as one message.
    expect(ids(unsettled([photo(1, 'look'), photo(2, '')], log('look [Image #1]\n [Image #2]')))).toEqual([])
    expect(ids(unsettled([photo(1, 'one'), photo(2, ''), sent(3, 'two')], log('one [Image #1]\n [Image #2]\ntwo')))).toEqual([])
  })
  it('settles a command on any later record, but not on those of the turn it waits for', () => {
    const compacted = page(0, 200, [{ key: '120:0', ts: null, kind: 'notice', text: 'Conversation compacted' }])
    const command = sent(1, '/compact')
    expect(ids(unsettled([command], compacted))).toEqual([])
    expect(ids(unsettled([{ ...command, state: 'unconfirmed' }], compacted))).toEqual([])
    expect(ids(unsettled([{ ...command, after: 150 }], compacted))).toEqual([1])
    expect(ids(unsettled([{ ...command, queued: true }], compacted))).toEqual([1])
    expect(ids(unsettled([{ ...command, state: 'sending' }], compacted))).toEqual([1])
    expect(ids(unsettled([sent(1, 'go')], compacted))).toEqual([1])
  })
  it('does not settle a command on a line beside the conversation or the end of a turn', () => {
    expect(ids(unsettled([sent(1, '/new')], page(0, 200, [info(120), turnEnd(130)])))).toEqual([1])
  })
  it('drops all messages when the log changes', () => {
    expect(ids(unsettled([sent(1, '/clear')], page(0, 10, [], 'next')))).toEqual([])
  })
  it('a message sent before there was a log waits for its item in the first one', () => {
    const first = [sent(1, 'hello', 0, null)]
    const bound = unsettled(first, page(0, 10, []))
    expect(bound).toMatchObject([{ id: 1, logId: 'log' }])
    expect(ids(unsettled(bound, page(0, 20, [user(10, 'hello')])))).toEqual([])
    expect(ids(unsettled(bound, page(0, 20, [], 'next')))).toEqual([])
  })
})

describe('text that a Stop left in the terminal', () => {
  const held = { status: 't0', logId: 'log', end: 100 }
  const work = (offset: number, kind: 'assistant' | 'interrupted') => ({ key: `${offset}:0`, ts: null, kind, text: 'x' }) as ChatItem

  it('is answered by work on a newer message, also when another turn follows', () => {
    const replied = [user(100, 'go'), work(110, 'assistant')]
    expect(isAnswered(page(0, 200, replied), held)).toBe(true)
    expect(isAnswered(page(0, 200, [...replied, user(120, 'next'), work(130, 'interrupted')]), held)).toBe(true)
    expect(isAnswered(page(0, 50, [], 'next'), held)).toBe(true)
  })
  it('is not answered by old work, by the rest of the stopped turn, or by its own record', () => {
    expect(isAnswered(page(0, 200, [user(10, 'go'), work(20, 'assistant')]), held)).toBe(false)
    expect(isAnswered(page(0, 200, [user(10, 'go'), work(100, 'assistant'), work(110, 'interrupted')]), held)).toBe(false)
    expect(isAnswered(page(0, 200, [user(100, 'write a poem')]), held)).toBe(false)
  })
})

describe('frozen tail', () => {
  const sent: SentMessage[] = [{ id: 1, text: 'x', state: 'pending', queued: false, logId: 'log', after: 200 }]
  const now = page(100, 300, [user(100), user(200)])

  it('hides what arrived after the freeze and says so', () => {
    expect(visibleTail(now, [], null, { end: 200, sent, preview: null })).toEqual({ sent, preview: null, hasNew: true })
    expect(visibleItems(now.items, 200)).toEqual([user(100)])
  })
  it('has nothing new for a line that says no more than a row', () => {
    const done: ChatItem = { key: '210:0', ts: null, kind: 'notice', text: 'Agent "Look" finished', finished: 's' }
    expect(visibleTail(page(100, 300, [user(100), done, turnEnd(220)]), [], null, { end: 200, sent: [], preview: null }).hasNew).toBe(false)
  })
  it('has nothing new while the log does not grow', () => {
    expect(visibleTail(now, [], null, { end: 300, sent, preview: null }).hasNew).toBe(false)
  })
  it('tells of a message that was sent after the freeze', () => {
    const frozen = { end: 300, sent, preview: null }
    const next: SentMessage = { ...sent[0]!, id: 2 }
    expect(visibleTail(now, [...sent, next], null, frozen)).toEqual({ sent, preview: null, hasNew: true })
    expect(visibleTail(now, sent, null, frozen).hasNew).toBe(false)
  })
  it('keeps the preview that was on the screen, and tells that it grew', () => {
    const then = { id: 'm', startedAt: '', text: 'a', final: false }
    const more = { ...then, text: 'ab' }
    const frozen = { end: 300, sent, preview: then }
    expect(visibleTail(now, [], { ...then }, frozen)).toMatchObject({ preview: then, hasNew: false })
    expect(visibleTail(now, [], more, frozen)).toMatchObject({ preview: then, hasNew: true })
    expect(visibleTail(now, [], more, { ...frozen, preview: null })).toMatchObject({ preview: null, hasNew: true })
    // Its record is newer than the freeze, so the text is still there once.
    expect(visibleTail(page(100, 400, [user(100), user(200), user(300)]), [], null, frozen)).toMatchObject({ preview: then, hasNew: true })
  })
})

describe('the drawn part of a long list', () => {
  const blocks = toBlocks(Array.from({ length: 1000 }, (_, n) => user(n)))
  const drawn = (span: Span) => blocksIn(blocks, span).map(block => Number.parseInt(block.key, 10))

  it('is the newest part, and the whole of a short list', () => {
    expect(drawn(NEWEST)).toHaveLength(NEWEST.from)
    expect(drawn(NEWEST).at(-1)).toBe(999)
    expect(blocksIn(blocks.slice(0, 5), NEWEST)).toHaveLength(5)
  })
  it('has rows on both sides of the prompt of a jump, and reaches the end near it', () => {
    const around = drawn(spanAround(blocks, '400:0')!)
    expect(around[0]).toBeLessThan(400)
    expect(around.at(-1)).toBeGreaterThan(400)
    expect(around.length).toBeLessThan(400)
    expect(drawn(spanAround(blocks, '990:0')!).at(-1)).toBe(999)
    expect(spanAround(blocks, '5000:0')).toBeNull()
  })
  it('stays the same when an older page comes in', () => {
    const span = spanAround(blocks.slice(300), '400:0')!
    expect(blocksIn(blocks, span).at(-1)).toBe(blocksIn(blocks.slice(300), span).at(-1))
  })
})

describe('openQuestion', () => {
  const at = (offset: number, content: object) => ({ key: `${offset}:0`, ts: null, ...content }) as ChatItem
  const ask = (offset: number, title = 'Which?') => at(offset, { kind: 'assistant', text: title, questions: [{ title, options: ['A'] }], callId: `call${offset}` })

  it('is the newest one, also after more work and the end of the turn', () => {
    const later = [at(3, { kind: 'assistant', text: 'I go on' }), at(4, { kind: 'info', text: 'x' }), at(5, { kind: 'turn_end', durationMs: 1 })]
    expect(openQuestion([ask(1, 'Old?'), ask(2), ...later])?.key).toBe('2:0')
    expect(openQuestion(later)).toBeNull()
  })

  it.each([
    ['a message of the user', { kind: 'user', text: 'A' }],
    ['a reply in the terminal', { kind: 'info', text: 'Answered: A', answers: ['call1'] }],
    ['a Stop', { kind: 'interrupted' }],
  ])('is over after %s', (_, content) => {
    expect(openQuestion([ask(1), at(2, content)])).toBeNull()
  })

  it('stays when a reply in the terminal is to the question before it', () => {
    const reply = at(3, { kind: 'info', text: 'Answered: A', answers: ['call1'] })
    expect(openQuestion([ask(1), ask(2), reply])?.key).toBe('2:0')
  })
})

describe('textAboveChoices', () => {
  const questions = [{ title: 'Which fruit?', options: ['Apple', 'Banana'] }]
  it.each([
    ['only the question and its options', 'Which fruit?\n- Apple\n- Banana', 'Which fruit?'],
    ['more words', 'I need to know.\nWhich fruit?\n- Apple\n- Banana', null],
    ['another list', 'Which fruit?\n- Apple\n- Banana (cheap)', null],
  ])('%s', (_name, text, shown) => {
    expect(textAboveChoices({ text, questions })).toBe(shown ?? text)
  })
})

describe('a question in a dialog', () => {
  const asked: ChatItem = { key: '2:0', ts: null, kind: 'assistant', text: 'Which size?', asks: 'q' }
  const answered = (text: string, isError: boolean): ChatItem => ({ key: '3:0', ts: null, kind: 'tool_result', callId: 'q', text, isError })
  it('is open until its call has a result', () => {
    expect(toBlocks([asked])).toMatchObject([{ kind: 'message', isOpenQuestion: true }])
    expect(toBlocks([asked, answered('The user answered', false)])[0]).not.toHaveProperty('isOpenQuestion')
    expect(toBlocks([asked, answered("The user doesn't want to proceed", true)])).toHaveLength(1)
  })
  it('a list that is held knows of a later result', () => {
    expect(toBlocks([asked], [asked, answered('The user answered', false)])[0]).not.toHaveProperty('isOpenQuestion')
    expect(toBlocks([asked], [asked, answered('<tool_use_error>no</tool_use_error>', true)])).toEqual([])
  })
  it('is not there when the agent could not ask it', () => {
    expect(toBlocks([asked, answered('<tool_use_error>InputValidationError: no previews</tool_use_error>', true)])).toEqual([])
  })
})

it('a waiting message that went back into the terminal is no message any more', () => {
  const sent = { id: 1, text: 'one', state: 'pending', queued: true, logId: 'log', after: 5 } as SentMessage
  const back = (offset: number, text: string) => ({ key: `${offset}:0`, ts: null, kind: 'taken_back', text }) as ChatItem
  expect(unsettled([sent], page(0, 20, [back(10, 'one')]))).toEqual([])
  expect(unsettled([sent], page(0, 20, [back(2, 'one'), back(10, 'two')]))).toEqual([sent])
  expect(toBlocks([back(1, 'one')])).toEqual([])
  // Also below a reader above the end, but not before the draft has it.
  const frozen = { end: 8, sent: [sent], preview: null }
  expect(visibleTail(page(0, 20, [back(10, 'one')]), [], null, frozen).sent).toEqual([])
  expect(visibleTail(page(0, 20, [back(10, 'one')]), [{ ...sent, returns: true }], null, frozen).sent).toEqual([sent])
  expect(visibleTail(page(0, 20, [user(10, 'one')]), [], null, frozen).sent).toEqual([sent])
})
