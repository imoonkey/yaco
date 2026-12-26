import { describe, expect, it } from 'vitest'
import { mergeNewer, mergeOlder, spanAround, toBlocks, visibleItems, type ChatItem, type Transcript } from '../transcript'
import { foldTurns, foldWith, rowsBuilder, turnFoldId, type ChatRow } from '../turnFold'

const at = (offset: number, content: object) => ({ key: `${offset}:0`, ts: null, ...content }) as ChatItem
const user = (offset: number) => at(offset, { kind: 'user', text: 'u' })
const mail = (offset: number) => at(offset, { kind: 'agent', from: 'w', text: 'm' })
const says = (offset: number, more: object = {}) => at(offset, { kind: 'assistant', text: 'a', ...more })
const tool = (offset: number, name = 'Bash') => at(offset, { kind: 'tool', callId: `c${offset}`, action: 'run', name, summary: '', input: '' })
const agent = (offset: number) => at(offset, { kind: 'subagent', callId: `s${offset}`, name: 'n' })
const notice = (offset: number, more: object = {}) => at(offset, { kind: 'notice', text: 'n', ...more })
const info = (offset: number, more: object = {}) => at(offset, { kind: 'info', text: 'i', ...more })
const end = (offset: number, durationMs = 60_000) => at(offset, { kind: 'turn_end', durationMs })

const fold = (items: ChatItem[], working: string[] = [], isCut = false) => foldTurns(toBlocks(items), new Set(working), isCut)
const show = (row: ChatRow) => (row.kind === 'fold' ? `${row.steps}+${row.messages}${row.durationMs ? ` ${row.durationMs / 1000}s` : ''}` : row.kind === 'message' ? `${row.item.kind} ${Number.parseInt(row.key, 10)}` : row.kind)
const shown = (...args: Parameters<typeof fold>) => fold(...args).map(show)
const turn = [user(1), says(2), tool(3), says(4), tool(5), tool(6), says(7), end(8)]

describe('the fold of a turn', () => {
  it('comes with the next prompt of the user, and not at the end of the turn', () => {
    expect(shown(turn)).toEqual(['user 1', 'assistant 2', 'tools', 'assistant 4', 'tools', 'turn_end 8', 'assistant 7'])
    expect(shown([...turn, mail(9), says(10)])).toContain('assistant 2')
    expect(shown([...turn, user(9)])).toEqual(['user 1', '3+2 60s', 'assistant 7', 'user 9'])
  })
  it('keeps the words before a dialog that stands beside another call', () => {
    const dialog = says(4, { asks: 'q', text: 'Which?\n\n1) A' })
    const done = at(5, { kind: 'tool_result', callId: 'q', text: '', isError: false })
    expect(shown([user(1), says(2), tool(3), dialog, tool(5), done, info(6, { text: 'Which? → A', answers: ['q'] }), tool(7), says(8), user(9)])).toContain('assistant 2')
  })
  it.each<[string, ChatItem[], string[]]>([
    ['an answer in several texts', [says(2), tool(3), says(4), notice(5), says(6)], ['1+1', 'assistant 4', 'notice 5', 'assistant 6']],
    ['the last text before a prompt in the middle of the work', [says(2), tool(3), says(4), tool(5)], ['1+1', 'assistant 4', 'tools']],
    ['a turn with nothing to hide', [says(2)], ['assistant 2']],
    ['a single row of tools', [tool(2), says(3), end(4)], ['tools', 'turn_end 4', 'assistant 3']],
    ['a turn without a text', [tool(2), agent(3), tool(4)], ['3+0']],
    ['what a command says', [notice(2), info(3)], ['notice 2', 'info 3']],
    ['a question with the words before it, and its answer', [tool(2), says(3), tool(4), says(5), says(6, { callId: 'q' }), info(7, { answers: ['q'] }), says(8), tool(9), says(10)],
      ['2+1', 'assistant 5', 'assistant 6', 'info 7', '1+1', 'assistant 10']],
    ['a dialog with questions, and a plan', [tool(2), says(3), says(4, { asks: 'q' }), info(5, { answers: ['q'] }), tool(6), says(7), says(8, { isPlan: true }), info(9, { answers: ['p'] }), tool(10), says(11)],
      ['tools', 'assistant 3', 'assistant 4', 'info 5', 'tools', 'assistant 7', 'assistant 8', 'info 9', 'tools', 'assistant 11']],
    ['an error', [says(2), tool(3), notice(4, { isError: true })], ['assistant 2', 'tools', 'notice 4']],
    ['a stop', [says(2), tool(3), says(4), at(5, { kind: 'interrupted' })], ['1+1', 'assistant 4', 'interrupted 5']],
    ['a file for the user', [says(2), tool(3, 'SendUserFile'), says(4)], ['assistant 2', 'tools', 'assistant 4']],
    ['a picture for the user', [says(2), tool(3, 'image_gen.generation'), says(4)], ['assistant 2', 'tools', 'assistant 4']],
    ['a notice in the work is hidden', [says(2), tool(3), notice(4), tool(5), says(6)], ['2+1', 'assistant 6']],
  ])('%s', (_name, items, rows) => {
    expect(shown([user(1), ...items, user(90)])).toEqual(['user 1', ...rows, 'user 90'])
  })
  it('the answer before each end of the work stays, when the agent woke up again, with the time of its own work', () => {
    const items = [user(1), says(2), tool(3), says(4), end(5), notice(6), tool(7), says(8), end(9, 12_000), says(10), end(11, 2_000), user(12)]
    expect(shown(items)).toEqual(['user 1', '1+1 60s', 'assistant 4', '1+0 12s', 'assistant 8', 'assistant 10', 'user 12'])
  })
  it('is found by a row inside it, and not by the answer', () => {
    const rows = fold([...turn, user(9)])
    const [, folded] = rows
    expect([2, 3, 4].map(n => foldWith(rows, `${n}:0`))).toEqual([folded, folded, folded])
    expect([1, 7, 9].map(n => foldWith(rows, `${n}:0`))).toEqual([undefined, undefined, undefined])
  })
  it('an agent that still runs stays in view', () => {
    const items = [user(1), says(2), tool(3), agent(4), tool(5), says(6), tool(7), says(8), user(9)]
    expect(shown(items, ['s4'])).toEqual(['user 1', '1+1', 'subagents', '2+1', 'assistant 8', 'user 9'])
    expect(shown(items)).toEqual(['user 1', '4+2', 'assistant 8', 'user 9'])
  })
  it('a message of another agent has its own turn', () => {
    expect(shown([user(1), says(2), tool(3), says(4), mail(5), says(6), tool(7), says(8), user(9)]))
      .toEqual(['user 1', '1+1', 'assistant 4', 'agent 5', '1+1', 'assistant 8', 'user 9'])
  })
})

it('an older page changes no row below the first one, wherever it is cut', () => {
  const all = [...turn, user(10), tool(11), says(12), agent(13), tool(14), says(15), says(16), mail(17), tool(18), says(19), notice(20), tool(21), says(22), user(23), says(24)]
  const page = (from: number, to: number): Transcript => ({ logId: 'l', start: from, end: to, items: all.slice(from, to), context: {}, epoch: 0 })
  for (let cut = 1; cut < all.length; cut++) {
    const below = page(cut, all.length)
    const keys = (items: ChatItem[], start: number) => foldTurns(toBlocks(items), new Set(), start > 0).map(({ key }) => key)
    const before = keys(below.items, cut)
    const joined = keys(mergeOlder(below, page(0, cut))!.items, 0)
    expect(joined.slice(joined.length - before.length + 1), `cut ${cut}`).toEqual(before.slice(1))
  }
})

it.each([true, false])('an older page decides at the seam what the full computation decides, in a long log (drawn: %s)', (isDrawn) => {
  let seed = 7
  const random = (n: number) => Math.floor((seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff * n)
  const all: ChatItem[] = []
  const kinds: ((offset: number) => ChatItem)[] = [
    user, mail, says, says, tool, tool, tool, agent, notice, info, end, end, o => at(o, { kind: 'compact_sizes', before: o, after: 1 }), o => notice(o, { text: 'Conversation compacted' }), o => end(o, 2_000), o => says(o, { asks: `c${o - 1}` }), o => at(o, { kind: 'interrupted' }),
    o => at(o, { kind: 'tool_result', callId: `c${o - random(4)}`, text: '', isError: random(9) === 0 }),
    o => notice(o, { finished: `s${o - random(40)}` }), o => notice(o, { finished: `s${o - random(40)}` }),
    o => at(o, { kind: 'user', text: ['/model a', '/rename a'][random(2)] }), o => at(o, { kind: 'user', text: 'u', images: 2 }),
    o => at(o, { kind: 'pictures', images: 1 }), o => at(o, { kind: 'pictures', images: 2 }),
    o => says(o, { asks: `q${o}`, text: 'Which?\n\n- a' }), o => info(o, { answers: [`q${o - 1 - random(6)}`], text: 'Which? → a' }),
    o => at(o, { kind: 'tool_result', callId: `q${o - random(4)}`, text: '', isError: false, images: 1 }),
    o => ({ ...user(o), ...(random(4) === 0 && { leaves: o - random(30) }) }),
  ]
  const isCommand = (item?: ChatItem) => item?.kind === 'user' && item.text.startsWith('/')
  const itsNotice = (offset: number) => notice(offset, { text: ['Set model to a', 'Kept model as a', 'Session renamed to: a'][random(3)] })
  for (let offset = 1; offset <= 2_000; offset++) all.push(isCommand(all.at(-1)) && random(4) > 0 ? itsNotice(offset) : kinds[random(kinds.length)]!(offset))
  const seen = (row: ChatRow): object => ({ ...row, item: undefined, ...(row.kind === 'fold' && { blocks: row.blocks.map(seen) }) })
  const rowsOf = ({ items, start }: Transcript) => foldTurns(toBlocks(visibleItems(items, undefined), items), new Set(), start > 0).map(seen)
  /** Each item below the page, decided from all that was held. */
  const decided = (items: ChatItem[]) => {
    const drawn = new Set(toBlocks(visibleItems(items, undefined), items).map(({ key }) => key))
    return items.map(item => (
      item.kind === 'notice' && drawn.has(item.key) ? { ...item, finished: undefined }
        : item.kind === 'turn_end' && !drawn.has(item.key) ? { ...item, isPlain: true as const } : item
    ))
  }
  const page = (from: number, to: number): Transcript => ({ logId: 'l', start: from, end: to, items: all.slice(from, to), context: {}, epoch: 0 })
  const build = rowsBuilder()
  let seams = 0
  let below: ChatRow | undefined
  let held = page(1_900, 1_950)
  let full = held
  for (let shownTo = 1_950; held.start > 0;) {
    const above = page(Math.max(0, held.start - 1 - random(60)), held.start)
    held = mergeOlder(held, above, isDrawn)!
    full = { ...full, start: above.start, items: [...above.items, ...(isDrawn ? decided(full.items) : full.items)] }
    if (shownTo < all.length) {
      const newer = page(shownTo, shownTo += 10)
      held = mergeNewer(held, newer)
      full = mergeNewer(full, newer)
    }
    expect(rowsOf(held), `from ${held.start}`).toEqual(rowsOf(full))
    const { blocks, rows } = build(visibleItems(held.items, undefined), held.items, new Set(), held.start > 0)
    expect(rows.map(seen), `from ${held.start}`).toEqual(rowsOf(held))
    expect(blocks).toEqual(toBlocks(visibleItems(held.items, undefined), held.items))
    if (rows.at(-1) === below) seams++
    below = rows.at(-1)
  }
  expect(seams).toBeGreaterThan(15)
})

it.each<[string, ChatItem[]]>([
  ['a call above it gets the result that comes below it', [user(9), at(10, { kind: 'tool_result', callId: 'c3', text: '', isError: false }), says(11), end(12), user(13), says(14)]],
  ['the turn above the message of an agent folds, because of a prompt further down', [mail(9), tool(10), says(11), user(13)]],
  ['the turn above the message of an agent stays open without one', [mail(9), tool(10), says(11)]],
])('at the seam, %s', (_name, below) => {
  const build = rowsBuilder()
  const whole = [mail(0), ...turn.slice(1), ...below]
  build(whole.slice(5), whole, new Set(), true)
  const { blocks, rows } = build(whole, whole, new Set(), false)
  expect(blocks).toEqual(toBlocks(whole))
  expect(rows).toEqual(fold(whole))
})

it('a question of a held list closes with an answer that comes after the list', () => {
  const items = [...turn, user(9), says(10, { asks: 'q' })]
  const build = rowsBuilder()
  const isOpen = (logged: ChatItem[]) => build(items, logged, new Set(), false).blocks.some(block => block.kind === 'message' && block.isOpenQuestion)
  expect(isOpen(items)).toBe(true)
  expect(isOpen([...items, at(11, { kind: 'tool_result', callId: 'q', text: '', isError: false })])).toBe(false)
})

it('a place inside a fold is found, and a prompt names the folds of its turn', () => {
  const rows = fold([...turn, user(9), tool(10), says(11), tool(12), says(13), user(14)])
  expect(spanAround(rows, '4:0')).toEqual(spanAround(rows, '7:0 fold'))
  expect(spanAround(rows, 'gone')).toBeNull()
  // The list was left while an agent parted the turn, so this line is not there now.
  expect(spanAround(rows, '11:0 fold')).toEqual(spanAround(rows, '13:0 fold'))
  expect(turnFoldId(rows, '1:0')).toBe('fold 9:0')
  expect(turnFoldId(rows, '9:0')).toBe('fold 14:0')
  expect(turnFoldId(rows, '14:0')).toBeNull()
})
