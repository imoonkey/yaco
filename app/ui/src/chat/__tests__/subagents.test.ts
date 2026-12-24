import { expect, it } from 'vitest'
import { findSubagent, foldSubagents, refOf, type FoldContext } from '../subagents'
import { toBlocks, type ChatItem } from '../transcript'

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 24, 9, 0, seconds)).toISOString()
const item = (offset: number, content: object): ChatItem => ({ key: `${offset}:0`, ts: at(offset), ...content }) as ChatItem
const start = (offset: number, callId = 'c1', extra: object = {}) => item(offset, { kind: 'subagent', callId, name: `job ${callId}`, ...extra })
const state = (offset: number, name: string, extra: object = {}) => item(offset, { kind: 'subagent_state', agentId: 'a1', state: name, ...extra })
const result = (offset: number, isError = false, callId = 'c1') => item(offset, { kind: 'tool_result', callId, text: '', isError })
const fold = (items: ChatItem[], context: Partial<FoldContext> = {}) =>
  foldSubagents(items, { running: new Set(), pendingFrom: Infinity, ...context }).get('c1')

it('a call runs while its hook or the open turn says so', () => {
  expect(fold([start(1)])).toMatchObject({ state: 'unknown', startedAt: at(1) })
  expect(fold([start(1)], { running: new Set(['c1']) })).toMatchObject({ state: 'running' })
  expect(fold([start(5)], { pendingFrom: 5 })).toMatchObject({ state: 'running' })
})

it('in the foreground it ends with its result', () => {
  expect(fold([start(1), result(9), state(9, 'done', { callId: 'c1', durationMs: 7500 })])).toMatchObject({ state: 'done', durationMs: 7500, agentId: 'a1' })
  expect(fold([start(1), result(9)])).toMatchObject({ state: 'done', durationMs: 8000 })
  expect(fold([start(1), result(9, true)])).toMatchObject({ state: 'failed' })
})

it('in the background it goes on after its result, and can wake up after its end', () => {
  const launched = [start(1), result(2), state(2, 'running', { callId: 'c1' })]
  expect(fold(launched)).toMatchObject({ state: 'running', startedAt: at(1), durationMs: undefined })
  const ended = [...launched, state(20, 'done')]
  expect(fold(ended)).toMatchObject({ state: 'done', durationMs: 19_000 })
  // The message that wakes it up is another call.
  const awake = [...ended, state(50, 'running')]
  expect(fold(awake)).toMatchObject({ state: 'running', startedAt: at(50), durationMs: undefined })
  expect(fold([...awake, state(60, 'stopped', { callId: 'c9' })])).toMatchObject({ state: 'stopped', durationMs: 10_000 })
})

it('a message to one that works does not start its clock again', () => {
  expect(fold([start(1, 'c1', { agentId: 'a1' }), state(1, 'running'), state(30, 'running'), state(40, 'done')])).toMatchObject({ state: 'done', durationMs: 39_000 })
})

it('ends with the process of the agent', () => {
  const launched = [start(1), result(2), state(2, 'running', { callId: 'c1' })]
  expect(fold(launched, { process: at(0) })).toMatchObject({ state: 'running' })
  expect(fold(launched, { process: at(10) })).toMatchObject({ state: 'unknown' })
  expect(fold([...launched, state(5, 'done')], { process: at(10) })).toMatchObject({ state: 'done' })
})

it('one that worked in the old process and wakes up in the new one works', () => {
  const launched = [start(1), result(2), state(2, 'running', { callId: 'c1' })]
  expect(fold([...launched, state(40, 'running')], { process: at(10) })).toMatchObject({ state: 'running', startedAt: at(40) })
})

it('a state whose start is not loaded is no row', () => {
  expect(foldSubagents([state(5, 'done')], { running: new Set(), pendingFrom: Infinity }).size).toBe(0)
})

it('is found by both ids', () => {
  const agents = foldSubagents([start(1), state(2, 'running', { callId: 'c1' }), start(3, 'c2')], { running: new Set(), pendingFrom: Infinity })
  expect([...agents.values()].map(refOf)).toEqual(['a1', 'c2'])
  expect(findSubagent(agents, 'a1')).toBe(findSubagent(agents, 'c1'))
})

it('those that start one after another are one block', () => {
  const text = item(8, { kind: 'assistant', text: 'x' })
  const blocks = toBlocks([start(1), result(2), state(2, 'running'), start(3, 'c2'), state(4, 'done'), text, start(9, 'c3')])
  expect(blocks.map(block => (block.kind === 'subagents' ? block.items.map(({ callId }) => callId) : block.kind))).toEqual([['c1', 'c2'], 'message', ['c3']])
})
