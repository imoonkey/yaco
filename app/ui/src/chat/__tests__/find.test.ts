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
it('leaves the marks of the query out only when no message has it as it is typed', () => {
  const code = item(1, { kind: 'assistant', text: 'so `a*b` it is' })
  const plain = item(2, { kind: 'assistant', text: 'the word ab' })
  expect(findMessages([code, plain], 'a*b')).toEqual(['1:0'])
  expect(findMessages([plain], 'a*b')).toEqual(['2:0'])
  expect(findMessages([plain], 'a*b', false)).toEqual([])
})
it('does not find what was rewound', () => {
  expect(findMessages([item(1, { kind: 'user', text: 'old' }), item(5, { kind: 'branch', leaves: 1 }), item(6, { kind: 'user', text: 'new old' })], 'old')).toEqual(['6:0'])
})
it('gives the place on the screen, also over the end of bold text', () => {
  document.body.innerHTML = '<p>I <b>merge</b> the <code>branch</code>. Merge\nthe branch.</p>'
  expect(rangesIn(document.body, 'merge the branch').map(String)).toEqual(['merge the branch', 'Merge\nthe branch'])
  expect(rangesIn(document.body, 'a^b')).toEqual([])
})
it('goes by what is on the screen: the words of a link and not its address, and the marks that a prompt shows', () => {
  const items = [item(1, { kind: 'assistant', text: 'read [the guide](https://example.org/unique-path) now' }), item(2, { kind: 'user', text: 'use **bold**' })]
  expect(findMessages(items, 'unique-path')).toEqual([])
  expect(findMessages(items, 'read the guide now')).toEqual(['1:0'])
  expect(findMessages([item(3, { kind: 'assistant', text: '```\n[guide](https://example.org/unique-path)\n```\nand `[a](b)` or [x](y)' })], 'unique-path')).toEqual(['3:0'])
  const code = [item(3, { kind: 'assistant', text: 'So **a** b:\n~~~\n[guide](https://example.org/tilde) a*b\n~~~' })]
  expect(findMessages(code, 'org/tilde')).toEqual(['3:0'])
  expect(findMessages(code, 'a*b')).toEqual(['3:0'])
  expect(findMessages(code, '**a** b')).toEqual(['3:0'])
  document.body.innerHTML = '<div class="chat-markdown"><p><b>a</b> b</p><code>a*b</code></div>'
  expect(rangesIn(document.body, 'a*b').map(String)).toEqual(['a*b'])
  expect(rangesIn(document.body, '**a** b').map(String)).toEqual(['a b'])
  expect(findMessages(items, 'use **bold')).toEqual(['2:0'])
  expect(findMessages(items, 'use bold')).toEqual([])
  document.body.innerHTML = '<p>use **bold**</p>'
  expect(rangesIn(document.body, 'use **bold**').map(String)).toEqual(['use **bold**'])
})
