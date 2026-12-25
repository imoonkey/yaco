import { expect, it } from 'vitest'
import { parseDiff } from '../../../lib/parseDiff'
import { aboutLines, countComments, withComment } from '../lineComments'

const added = Array.from({ length: 8 }, (_, i) => `+new ${i + 2}`)
const parsed = parseDiff(['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,9 @@', ' one', '-two', ...added, ''].join('\n'), 'a.ts')

it('quotes the lines as they are now, and only the first of a long range', () => {
  expect(aboutLines(parsed, 1, 2)).toBe('a.ts:1-2\n> one\n> new 2\n')
  expect(aboutLines(parsed, 3, 3)).toBe('a.ts:3\n> new 3\n')
  expect(aboutLines(parsed, 1, 9)).toBe('a.ts:1-9\n> one\n> new 2\n> new 3\n> new 4\n> new 5\n> ...\n')
})

it('puts each comment below what the draft has, and counts only comments', () => {
  const one = withComment('', `${aboutLines(parsed, 3, 3)}Why?`)
  expect(one).toBe('a.ts:3\n> new 3\nWhy?')
  const two = withComment(`Look at b.ts:7\n${one}\n`, `${aboutLines(parsed, 1, 2)}No.`)
  expect(two).toBe('Look at b.ts:7\na.ts:3\n> new 3\nWhy?\n\na.ts:1-2\n> one\n> new 2\nNo.')
  expect(countComments(two)).toBe(2)
})

it('leaves the start of an answer at the end, and goes below an answer', () => {
  const start = '> Merge PR 12?\nMy answer: '
  const one = withComment(start, 'a.ts:3\n> new 3\nWhy?')
  expect(one).toBe(`a.ts:3\n> new 3\nWhy?\n\n${start}`)
  expect(withComment(one, 'a.ts:4\n> new 4\nNo.')).toBe(`a.ts:3\n> new 3\nWhy?\n\na.ts:4\n> new 4\nNo.\n\n${start}`)
  expect(withComment(`${start}yes`, 'a.ts:3\n> new 3\nWhy?')).toBe(`${start}yes\n\na.ts:3\n> new 3\nWhy?`)
})
