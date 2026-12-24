import { Fzf, byLengthAsc, extendedMatch } from 'fzf'
import type { FzfResultItem, Tiebreaker } from 'fzf'
import { indexPaths, isScored, maxScore, plainTerms, scoreTerm, type PathIndex, type Term } from './fuzzyScore'

export type SearchEntry = { name: string; path: string; type: 'file' | 'dir' }

export type FuzzyResult = {
  entry: SearchEntry
  positions: Set<number>
}

function byRecency(recentFiles: string[]): Tiebreaker<SearchEntry> {
  const recencyMap = new Map(recentFiles.map((f, i) => [f, i]))
  return (a, b) => {
    const aIdx = recencyMap.get(a.item.path) ?? recentFiles.length
    const bIdx = recencyMap.get(b.item.path) ?? recentFiles.length
    return aIdx - bIdx
  }
}

const MAX_RESULTS = 30

function find(files: SearchEntry[], query: string, recentFiles: string[]): FzfResultItem<SearchEntry>[] {
  return new Fzf(files, {
    selector: (entry: SearchEntry) => entry.path,
    tiebreakers: [byRecency(recentFiles), byLengthAsc],
    limit: MAX_RESULTS,
    forward: query.includes('/'),
    match: extendedMatch,
  }).find(query)
}

const indexes = new WeakMap<SearchEntry[], PathIndex>()

function indexOf(files: SearchEntry[]): PathIndex {
  let index = indexes.get(files)
  if (!index) {
    index = indexPaths(files.map(f => f.path))
    indexes.set(files, index)
  }
  return index
}

/** The files that can be in the results, in the order of `files`: the best of those that
 *  `fuzzyScore` can score, and all others. */
function candidates(files: SearchEntry[], terms: Term[], recentFiles: string[]): SearchEntry[] {
  const index = indexOf(files)
  const recency = new Map(recentFiles.map((f, i) => [f, i]))
  const rank = (i: number, score: number) => {
    const { path } = files[i]!
    return { i, score, recency: recency.get(path) ?? recentFiles.length, length: path.length }
  }
  type Rank = ReturnType<typeof rank>
  const compare = (a: Rank, b: Rank) =>
    b.score - a.score || a.recency - b.recency || a.length - b.length || a.i - b.i

  const highest = terms.reduce((sum, term) => sum + maxScore(term), 0)
  const best: Rank[] = []
  const unscored: number[] = []
  for (let i = 0; i < files.length; i++) {
    if (!isScored(index, i)) {
      unscored.push(i)
      continue
    }
    const entry = rank(i, highest)
    const worst = best[MAX_RESULTS - 1]
    if (worst && compare(entry, worst) > 0) continue
    for (const term of terms) {
      const others = entry.score - maxScore(term)
      const score = scoreTerm(index, i, term, worst ? worst.score - others : 0)
      entry.score = score < 0 ? -1 : others + score
      if (score < 0) break
    }
    if (entry.score < 0 || (worst && compare(entry, worst) > 0)) continue
    if (worst) best.pop()
    const at = best.findIndex(other => compare(entry, other) < 0)
    best.splice(at < 0 ? best.length : at, 0, entry)
  }
  return [...best.map(b => b.i), ...unscored].sort((a, b) => a - b).map(i => files[i]!)
}

/**
 * Fuzzy-search entries using fzf algorithm.
 * - Multi-term: spaces split into AND terms via extendedMatch
 * - Empty query: recent files first, then the order of the entries
 * - Path-aware: forward matching when query contains '/'
 * - Results capped at MAX_RESULTS
 */
export function fuzzySearch(
  files: SearchEntry[],
  query: string,
  recentFiles: string[],
): FuzzyResult[] {
  const trimmed = query.trim()
  if (!trimmed) {
    const fileMap = new Map(files.map(f => [f.path, f]))
    const seen = new Set<string>()
    const result: FuzzyResult[] = []
    for (const path of recentFiles) {
      const f = fileMap.get(path)
      if (f && !seen.has(path)) {
        seen.add(path)
        result.push({ entry: f, positions: new Set() })
      }
      if (result.length >= MAX_RESULTS) return result
    }
    for (const f of files) {
      if (!seen.has(f.path)) {
        seen.add(f.path)
        result.push({ entry: f, positions: new Set() })
      }
      if (result.length >= MAX_RESULTS) return result
    }
    return result
  }

  const terms = plainTerms(trimmed)
  return find(terms ? candidates(files, terms, recentFiles) : files, trimmed, recentFiles)
    .map(r => ({ entry: r.item, positions: r.positions }))
}

/** Map path-level positions to name-level positions for display */
export function namePositions(entry: SearchEntry, pathPositions: Set<number>): Set<number> {
  const nameStart = entry.path.length - entry.name.length
  const result = new Set<number>()
  for (const p of pathPositions) {
    if (p >= nameStart) result.add(p - nameStart)
  }
  return result
}
