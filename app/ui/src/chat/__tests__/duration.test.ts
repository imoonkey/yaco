import { expect, it } from 'vitest'
import { formatDuration } from '../duration'

it.each([
  [49, '<0.1 s'], [50, '0.1 s'], [7939, '7.9 s'], [9949, '9.9 s'], [9950, '10 s'], [59_600, '1m 00s'], [134_000, '2m 14s'], [3_900_000, '1h 05m'],
])('%d ms is %s', (ms, text) => expect(formatDuration(ms)).toBe(text))
