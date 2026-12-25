import { describe, it, expect } from 'vitest'
import { computeDisambigSuffixes, tabCloseLabel } from '../tabLabels'

describe('tabCloseLabel', () => {
  it('labels a plain file tab by basename', () => {
    expect(tabCloseLabel('src/a.ts')).toBe('Close a.ts')
  })

  it('marks a plain diff tab "(diff)" so it stays unique against its file sibling', () => {
    // Regression: a file tab and its working-tree diff tab both rendered
    // "Close a.ts", colliding in the accessibility tree.
    expect(tabCloseLabel('diff:src/a.ts')).toBe('Close a.ts (diff)')
    expect(tabCloseLabel('src/a.ts')).not.toBe(tabCloseLabel('diff:src/a.ts'))
  })

  it('leaves a compare diff tab to its base..compare suffix (already unique)', () => {
    expect(tabCloseLabel('diff:src/a.ts?base=main&compare=HEAD')).toBe('Close a.ts (main..HEAD)')
  })
})

it('tells two diffs of files with one name apart by the folder of the file', () => {
  expect(computeDisambigSuffixes(['diff:src/a.ts', 'diff:lib/a.ts'])).toEqual(new Map([['diff:src/a.ts', 'src'], ['diff:lib/a.ts', 'lib']]))
})
