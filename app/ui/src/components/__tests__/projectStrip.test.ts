import { describe, expect, it } from 'vitest'
import { closedPills } from '../projectStrip'

// Three pills of 100 px and their gaps are in one row of 320 px.
const pills = (n: number) => Array.from({ length: n }, () => 100)
const shown = (n: number, active: number, room = 320) => [...closedPills(pills(n), active, room)]

describe('closedPills', () => {
  it('shows all when they fit in three rows', () => {
    expect(shown(4, 0)).toHaveLength(4)
    expect(shown(9, 0)).toHaveLength(9)
  })
  it('keeps the last place for the control', () => {
    expect(shown(10, 0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('gives the last visible place to an open project of the hidden part', () => {
    expect(shown(29, 20)).toEqual([0, 1, 2, 3, 4, 5, 6, 20])
    expect(shown(29, 8)).toEqual([0, 1, 2, 3, 4, 5, 6, 8])
    expect(shown(29, 7)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('makes room for a wide open project', () => {
    const widths = pills(29)
    widths[20] = 200
    expect([...closedPills(widths, 20, 320)]).toEqual([0, 1, 2, 3, 4, 5, 20])
  })
  it('shows more in a wide strip', () => {
    expect(shown(29, 0, 800)).toHaveLength(21)
  })
})
