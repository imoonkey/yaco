import { expect, it } from 'vitest'
import { viewShift } from './viewShift'

const rows = (...ids: string[]) => new Map(ids.map((id, i) => [id, { id, x: 0, y: i * 42, width: 280, height: 36, depth: 0 }]))

it('follows the rows on screen when rows above them come or go', () => {
  expect(viewShift(rows('a', 'b', 'c', 'd'), rows('a', 'new', 'b', 'c', 'd'), 42, 168)).toBe(42)
  expect(viewShift(rows('a', 'b', 'c', 'd'), rows('b', 'c', 'd'), 42, 168)).toBe(-42)
})

it('ignores a change below the view, and one row that goes to another place', () => {
  expect(viewShift(rows('a', 'b', 'c', 'd'), rows('a', 'b', 'new', 'c', 'd'), 0, 80)).toBe(0)
  expect(viewShift(rows('a', 'b', 'c', 'd', 'e'), rows('b', 'c', 'd', 'e', 'a'), 0, 210)).toBe(-42)
  expect(viewShift(rows('a'), rows('b'), 0, 80)).toBe(0)
})
