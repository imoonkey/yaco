import { describe, expect, it } from 'vitest'
import { fuzzySearch, type SearchEntry } from '../fuzzySearch'

const toEntry = (path: string): SearchEntry => ({ path, name: path.split('/').pop()!, type: 'file' })
const paths = (files: string[], query: string, recent: string[] = []) =>
  fuzzySearch(files.map(toEntry), query, recent).map(r => r.entry.path)

describe('order of equal scores', () => {
  const files = ['a/long/way/down/foo.ts', 'b/way/foo.ts', 'c/foo.ts']

  it('puts the shorter path first', () => {
    expect(paths(files, 'foo')).toEqual(['c/foo.ts', 'b/way/foo.ts', 'a/long/way/down/foo.ts'])
  })

  it('puts recent files before the shorter path, the last opened first', () => {
    expect(paths(files, 'foo', [files[0]!, files[1]!])).toEqual(files)
  })
})
