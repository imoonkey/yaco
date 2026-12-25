// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { findMessages, rangesIn } from '../find'
import type { ChatItem } from '../transcript'

const item = (n: number, more: object): ChatItem => ({ key: `${n}:0`, ts: null, ...more }) as ChatItem

it('finds prompts, answers and messages of agents, without case, marks of bold and code, or the length of a space', () => {
  const items = [
    item(1, { kind: 'user', text: 'Merge the\nbranch' }),
    item(2, { kind: 'assistant', text: 'I **merge** the `branch` now' }),
    item(3, { kind: 'agent', from: 'w', text: 'merge the branch?' }),
    item(4, { kind: 'tool_result', callId: 'c', text: 'merge the branch', isError: false }),
    item(5, { kind: 'assistant', text: 'other' }),
  ]
  expect(findMessages(items, ' merge the  branch')).toEqual(['1:0', '2:0', '3:0'])
  expect(findMessages(items, 'branch?')).toEqual(['3:0'])
  expect(findMessages(items, 'my_name(')).toEqual([])
  expect(findMessages(items, '  ')).toEqual([])
  expect(findMessages(items, '**')).toEqual([])
})
it('does not find what was rewound', () => {
  expect(findMessages([item(1, { kind: 'user', text: 'old' }), item(5, { kind: 'branch', leaves: 1 }), item(6, { kind: 'user', text: 'new old' })], 'old')).toEqual(['6:0'])
})
it('gives the place on the screen, also over the end of bold text', () => {
  document.body.innerHTML = '<p>I <b>merge</b> the <code>branch</code>. Merge\nthe branch.</p>'
  expect(rangesIn(document.body, 'merge the branch').map(String)).toEqual(['merge the branch', 'Merge\nthe branch'])
  expect(rangesIn(document.body, 'a^b')).toEqual([])
})
