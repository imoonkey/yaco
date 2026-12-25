import { Fragment, useEffect, useMemo, useState } from 'react'
import { loadDiffHighlighter, type LineTokenizer } from '../lib/diffHighlight'
import { diffLineKind } from './diffLine'
import type { CutText } from './ToolText'
import type { Diff } from './transcript'
import { ShowAll } from './ShowAll'
import { cutAtGap, useWholeText } from './wholeText'

const NO_TOKENIZERS: ReadonlyMap<string, LineTokenizer> = new Map()
/** Each line is parsed at each draw, and each word of it can be an element. */
const MAX_COLOURED = 50_000
const MAX_LINES = 5000
const GAP = /^… \[\d+ characters not shown\]$/

/** The file of each line. A change of several files has a head for each, and below a gap nothing
 * says which file it is. */
function withPaths(lines: string[], only: string | undefined): { line: string; path?: string }[] {
  let path = only
  return lines.map((line) => {
    if (only === undefined && diffLineKind(line) === 'heading') {
      path = GAP.test(line) ? undefined : line.slice(Math.max(line.indexOf(' ') + 1, line.lastIndexOf(' → ') + 3))
      return { line }
    }
    return GAP.test(line) ? { line } : { line, path }
  })
}

/** Neighbours of one kind as one element. */
function joined(lines: { line: string }[]): { line: string; path?: string }[] {
  const runs: { kind: string; lines: string[] }[] = []
  for (const { line } of lines) {
    const kind = diffLineKind(line)
    if (runs.at(-1)?.kind === kind) runs.at(-1)!.lines.push(line)
    else runs.push({ kind, lines: [line] })
  }
  return runs.map(run => ({ line: run.lines.join('\n') }))
}

function useTokenizers(paths: string): ReadonlyMap<string, LineTokenizer> {
  const [loaded, setLoaded] = useState(NO_TOKENIZERS)
  useEffect(() => {
    let isGone = false
    const names = paths.split('\n').filter(Boolean)
    void Promise.all(names.map(async name => [name, await loadDiffHighlighter(name)] as const)).then((all) => {
      if (!isGone) setLoaded(new Map(all.flatMap(([name, tokenize]) => (tokenize ? [[name, tokenize]] : []))))
    })
    return () => { isGone = true }
  }, [paths])
  // What is loaded can still be that of a shorter text.
  return paths === '' ? NO_TOKENIZERS : loaded
}

export function ToolDiff({ diff, path: only, log, itemKey }: { diff: Diff; path?: string } & Pick<CutText, 'log' | 'itemKey'>) {
  const whole = useWholeText({ text: diff.text, isCut: diff.isCut, log, itemKey }, 'diff')
  const lines = useMemo(() => {
    const all = withPaths(whole.text.split('\n'), only)
    return all.length > MAX_LINES ? joined(all) : all
  }, [whole.text, only])
  const gap = whole.load ? lines.findIndex(({ line }) => cutAtGap(line)[0].endsWith(' characters not shown]')) : -1
  const paths = whole.text.length > MAX_COLOURED ? '' : [...new Set(lines.flatMap(({ path }) => path ?? []))].join('\n')
  const tokenizers = useTokenizers(paths)
  return (
    <pre className="chat-tool-text chat-diff" aria-label="Diff">
      {lines.map(({ line, path }, i) => {
        const kind = diffLineKind(line)
        const showAll = i === gap && <ShowAll {...whole} />
        const tokenize = kind === 'hunk' || path === undefined ? undefined : tokenizers.get(path)
        if (!tokenize) return <span key={i} data-line={kind}>{line || ' '}{showAll}</span>
        return (
          <span key={i} data-line={kind} data-code>
            <i>{line.charAt(0)}</i>
            {tokenize(line.slice(1)).map(({ text, cls }, n) => (cls ? <span key={n} className={cls}>{text}</span> : <Fragment key={n}>{text}</Fragment>))}
            {showAll}
          </span>
        )
      })}
    </pre>
  )
}

export function DiffCounts({ diff: { added, removed } }: { diff: Pick<Diff, 'added' | 'removed'> }) {
  return (
    <span className="shrink-0 text-ui-sm" style={{ fontFamily: 'var(--font-mono)' }}>
      <span style={{ color: 'var(--sol-green)' }}>+{added}</span> <span style={{ color: 'var(--sol-red)' }}>−{removed}</span>
    </span>
  )
}
