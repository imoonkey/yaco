import { Fzf, byLengthAsc, extendedMatch } from 'fzf'
import { describe, expect, it } from 'vitest'
import { indexPaths, isScored, plainTerms, scoreTerm } from '../fuzzyScore'
import { fuzzySearch, type SearchEntry } from '../fuzzySearch'

/** The same numbers in each run (mulberry32). */
function randomFrom(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % below
  }
}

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

it('lists the recent files that are still there first without a query, each one time and 30 in all', () => {
  const files = Array.from({ length: 40 }, (_, i) => `f${i}`)
  const rest = files.filter(path => path !== 'f7' && path !== 'f3')
  expect(paths(files, ' ', ['f7', 'gone', 'f3', 'f7'])).toEqual(['f7', 'f3', ...rest.slice(0, 28)])
  expect(paths(['a', 'b'], '', [])).toEqual(['a', 'b'])
})

it('gives the positions of the match', () => {
  expect(fuzzySearch([toEntry('src/foo.ts'), toEntry('README.md')], 'foo', [])[0]!.positions).toEqual(new Set([4, 5, 6]))
})

describe('the same files in the same order as a search of all files with fzf', () => {
  /** The complete search, with no choice of candidates before it. */
  function searchAll(files: SearchEntry[], query: string, recent: string[]) {
    const recency = (path: string) => (recent.includes(path) ? recent.indexOf(path) : recent.length)
    return new Fzf(files, {
      selector: (entry: SearchEntry) => entry.path,
      tiebreakers: [(a, b) => recency(a.item.path) - recency(b.item.path), byLengthAsc],
      limit: 30,
      forward: query.includes('/'),
      match: extendedMatch,
    }).find(query).map(r => r.item.path)
  }

  // Few letters, so that most queries match many paths, with gaps and equal scores.
  it.each([
    ['plain paths', [...'aabbcABC12/._- '], [...'aabbcA1/._- ']],
    ['other scripts', [...'aabcÉéÄß中ıſ/. '], [...'aabceéä中is/ ']],
    ['operators', [...'aabcAB1/ .$!|'], [...'aabc1/  !$|^\'\\']],
  ])('%s', (_, pathChars, queryChars) => {
    const random = randomFrom(1)
    const text = (chars: string[], length: number) => Array.from({ length }, () => chars[random(chars.length)]!).join('')
    let found = 0
    for (let round = 0; round < 50; round++) {
      const files = Array.from({ length: 120 }, () => toEntry(text(pathChars, 1 + random(40))))
      const recent = [...new Set(Array.from({ length: random(8) }, () => files[random(files.length)]!.path))]
      // Half of the words are a part of a path with some letters left out.
      const part = [...files[random(files.length)]!.path].slice(random(10)).filter(() => random(6) > 0).join('')
      const word = random(2) ? text(queryChars, 1 + random(9)) : part.slice(0, 12)
      for (let length = 1; length <= word.length; length++) {
        const query = word.slice(0, length).trim()
        if (!query) continue
        const all = searchAll(files, query, recent)
        found += all.length
        expect(fuzzySearch(files, query, recent).map(r => r.entry.path), JSON.stringify(query)).toEqual(all)
      }
    }
    expect(found).toBeGreaterThan(1000)
  })

  it.each([
    ['an escaped space', 'a\\ b', ['a/b', 'xa b', 'a/x b']],
    ['a path that is not scored', 'ab1', [`a${'/'.repeat(2000)}xb1`, 'a/x/b/x/1', 'xaxbx1']],
    ['a word that is not scored', 'a'.repeat(101), ['a'.repeat(101), `x/${'a'.repeat(120)}`]],
  ])('%s', (_, query, files) => {
    const entries = files.map(toEntry)
    const all = searchAll(entries, query, [])
    expect(all).not.toEqual([])
    expect(fuzzySearch(entries, query, []).map(r => r.entry.path)).toEqual(all)
  })
})

describe('the score of a path', () => {
  it('is the score of fzf, or -1 with no match', () => {
    const random = randomFrom(2)
    const text = (chars: string, length: number) => Array.from({ length }, () => chars[random(chars.length)]!).join('')
    const wrong: unknown[] = []
    let matched = 0
    for (let round = 0; round < 20000; round++) {
      const path = text('aabbcABC12/._-', 1 + random(30))
      const from = random(path.length)
      const word = random(2) ? text('aabbcA1/._-', 1 + random(6)) : path.slice(from, from + 1 + random(6))
      const expected = new Fzf([path], { match: extendedMatch }).find(word)[0]?.score ?? -1
      const score = scoreTerm(indexPaths([path]), 0, plainTerms(word)![0]!, 0)
      if (score !== expected) wrong.push({ path, word, score, expected })
      if (expected > 0) matched++
    }
    expect(wrong).toEqual([])
    expect(matched).toBeGreaterThan(1000)
  })

  it('is left to fzf for a path or a word that does not fit the rows', () => {
    const index = indexPaths(['a'.repeat(1025), 'a'.repeat(1024), 'é', 'a'])
    expect([0, 1, 2, 3].map(i => isScored(index, i))).toEqual([false, true, false, true])
    expect(plainTerms('a'.repeat(100))).toHaveLength(1)
    expect(plainTerms('a'.repeat(101))).toBeNull()
  })
})

it('finds full-width and half-width signs with each other', () => {
  const files = ['文档/设计（草稿）.md', 'src/api(1).ts'].map((path): SearchEntry => ({ name: path.split('/').pop()!, path, type: 'file' }))
  const paths = (query: string) => fuzzySearch(files, query, []).map(r => r.entry.path)
  expect(paths('设计(草稿')).toEqual(['文档/设计（草稿）.md'])
  expect(paths('ａｐｉ（1')).toEqual(['src/api(1).ts'])
})
