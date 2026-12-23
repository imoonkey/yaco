import { describe, expect, it } from 'vitest'
import { spliceText } from '../spliceText'

describe('spliceText', () => {
  it.each([
    ['', null, 'hi', 'hi|'],
    ['look at', null, 'this', 'look at this|'],
    ['look at\n', null, 'this', 'look at\nthis|'],
    ['ab cd', { start: 3, end: 3 }, 'x', 'ab x| cd'],
    ['ab cd', { start: 0, end: 2 }, 'x', 'x| cd'],
    ['ab', { start: 9, end: 9 }, 'x', 'ab x|'], // The text got shorter since.
  ])('%j at %j', (text, selection, insert, expected) => {
    const result = spliceText(text, selection, insert)
    expect(`${result.text.slice(0, result.caret)}|${result.text.slice(result.caret)}`).toBe(expected)
  })
})
