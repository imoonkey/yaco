// The score that fzf gives to a path, without the positions of the match. It reads flat
// arrays, so that a search of ten thousands of paths takes milliseconds.
// Only for plain terms and ASCII paths: `plainTerms` and `isScored` tell.

/** `fuzzyMatchV2` of fzf takes another algorithm above 100 * 1024 cells. */
const MAX_TERM = 100
const MAX_PATH = 1024
const MAX_ASCII = 127

const SCORE_MATCH = 16
const GAP_START = -3
const GAP_EXTENSION = -1
const BONUS_BOUNDARY = 8
const BONUS_CAMEL = 7
const BONUS_CONSECUTIVE = 4
const MAX_PER_CHAR = SCORE_MATCH + BONUS_BOUNDARY

const NON_WORD: number = 0
const LOWER = 1
const UPPER = 2
const DIGIT = 3

export interface PathIndex {
  /** The characters of all paths, one path after the other. */
  chars: Uint8Array
  lowerChars: Uint8Array
  /** What a match that starts at the character earns for its place. */
  bonus: Uint8Array
  /** Path `i` is at `starts[i]` up to `starts[i + 1]`; empty when it is not scored. */
  starts: Uint32Array
}

function charClassOf(char: number): number {
  if (char >= 97 && char <= 122) return LOWER
  if (char >= 65 && char <= 90) return UPPER
  if (char >= 48 && char <= 57) return DIGIT
  return NON_WORD
}

function bonusOf(before: number, at: number): number {
  if (at === NON_WORD || before === NON_WORD) return BONUS_BOUNDARY
  if (before === LOWER && at === UPPER) return BONUS_CAMEL
  if (before !== DIGIT && at === DIGIT) return BONUS_CAMEL
  return 0
}

export function indexPaths(paths: string[]): PathIndex {
  const size = paths.reduce((sum, path) => sum + path.length, 0)
  const chars = new Uint8Array(size)
  const lowerChars = new Uint8Array(size)
  const bonus = new Uint8Array(size)
  const starts = new Uint32Array(paths.length + 1)
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!
    const start = starts[i]!
    let end = path.length <= MAX_PATH ? start + path.length : start
    let before = NON_WORD
    for (let at = start; at < end; at++) {
      const char = path.charCodeAt(at - start)
      if (char > MAX_ASCII) { end = start; break }
      const charClass = charClassOf(char)
      chars[at] = char
      lowerChars[at] = charClass === UPPER ? char + 32 : char
      bonus[at] = bonusOf(before, charClass)
      before = charClass
    }
    starts[i + 1] = end
  }
  return { chars, lowerChars, bonus, starts }
}

export const isScored = (index: PathIndex, i: number): boolean => index.starts[i]! < index.starts[i + 1]!

export interface Term {
  chars: number[]
  caseSensitive: boolean
}

/** The terms of a query, or null when one of them can be more than text to fzf. */
export function plainTerms(query: string): Term[] | null {
  const words = query.split(/ +/)
  if (!words.every(word => /^[!-~]+$/.test(word) && !/[!'^$|\\]/.test(word) && word.length <= MAX_TERM)) return null
  return words.map(word => ({
    chars: Array.from(word, char => char.charCodeAt(0)),
    caseSensitive: word !== word.toLowerCase(),
  }))
}

/** No match of the term scores more: the first character counts its bonus twice. */
export const maxScore = (term: Term): number => term.chars.length * MAX_PER_CHAR + BONUS_BOUNDARY

// Two rows of the matrix of fzf: one row for each character of the term, and only the last
// row is read again. Column 0 is the character before the first match.
const scoreRows = [new Int16Array(MAX_PATH + 1), new Int16Array(MAX_PATH + 1)] as const
/** How many characters in a row match up to here; 0 when the match does not end here. */
const runRows = [new Int16Array(MAX_PATH + 1), new Int16Array(MAX_PATH + 1)] as const
/** Where each character of the term is found first, after the one before it. */
const firsts = new Int32Array(MAX_TERM)

/** The score of the best match of `term` in path `i`, or -1 when there is none or it is
 *  below `needed`. */
export function scoreTerm({ chars, lowerChars, bonus, starts }: PathIndex, i: number, term: Term, needed: number): number {
  const text = term.caseSensitive ? chars : lowerChars
  const pattern = term.chars
  const start = starts[i]!
  const end = starts[i + 1]!

  let at = start
  for (let p = 0; p < pattern.length; p++, at++) {
    const char = pattern[p]!
    while (at < end && text[at] !== char) at++
    if (at === end) return -1
    firsts[p] = at
  }
  let last = end - 1
  while (text[last] !== pattern[pattern.length - 1]) last--

  const origin = firsts[0]! - 1
  let best = 0
  for (let p = 0; p < pattern.length; p++) {
    const char = pattern[p]!
    const from = firsts[p]!
    const scores = scoreRows[p % 2]!
    const runs = runRows[p % 2]!
    const lastScores = scoreRows[1 - p % 2]!
    const lastRuns = runRows[1 - p % 2]!
    let left = 0
    let gap = GAP_START
    best = 0
    for (let c = from; c <= last; c++) {
      const column = c - origin
      let score = left + gap
      let run = 0
      gap = GAP_EXTENSION
      if (text[c] === char) {
        const own = bonus[c]!
        let matched: number
        if (p === 0) {
          matched = SCORE_MATCH + own * 2
          run = 1
        } else {
          matched = lastScores[column - 1]! + SCORE_MATCH
          run = lastRuns[column - 1]! + 1
          let earned = own
          if (own === BONUS_BOUNDARY) run = 1
          else if (run > 1) earned = Math.max(own, BONUS_CONSECUTIVE, bonus[c - run + 1]!)
          if (matched + earned < score) {
            earned = own
            run = 0
          }
          matched += earned
        }
        // The first character always starts a match, also when the gap before it scores more.
        if (p === 0 || matched >= score) {
          score = matched
          gap = GAP_START
        }
        if (score > best) best = score
      }
      left = score > 0 ? score : 0
      scores[column] = left
      runs[column] = run
    }
    if (best + (pattern.length - 1 - p) * MAX_PER_CHAR < needed) return -1
  }
  return best
}
