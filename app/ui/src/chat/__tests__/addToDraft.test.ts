// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { addToDraft, draftWith } from '../addToDraft'
import { dictate, setDraftAt } from '../dictation'
import { getChatSession } from '../sessionStore'

const START = '> Merge PR 12?\nMy answer: '

it('puts each comment below what the draft has', () => {
  expect(draftWith('', 'a.ts:3\n> new\nWhy?')).toBe('a.ts:3\n> new\nWhy?')
  expect(draftWith('First.\n', 'a.ts:3\n> new\nWhy?')).toBe('First.\n\na.ts:3\n> new\nWhy?')
})

it('leaves the start of an answer at the end, and goes below an answer', () => {
  const one = draftWith(START, 'a.ts:3\n> new\nWhy?')
  expect(one).toBe(`a.ts:3\n> new\nWhy?\n\n${START}`)
  expect(draftWith(one, 'b.md:4\n> old\nNo.')).toBe(`a.ts:3\n> new\nWhy?\n\nb.md:4\n> old\nNo.\n\n${START}`)
  expect(draftWith(`${START}yes`, 'a.ts:3\n> new\nWhy?')).toBe(`${START}yes\n\na.ts:3\n> new\nWhy?`)
})

it('puts the caret after the comment, also above an open answer', () => {
  setDraftAt('s', START, START.length)
  addToDraft('s', 'a.md:3\n> new\n')
  dictate('s', 'Why?')
  expect(getChatSession('s').draft).toBe(`a.md:3\n> new\nWhy?\n\n${START}`)
})
