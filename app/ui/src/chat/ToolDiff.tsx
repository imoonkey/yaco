// The change of an edit: its lines with their signs, colored as in the diff view.
import type { Diff } from './transcript'

/** By the first character. A line without one of these is a file heading or a mark. */
const LINE_KIND: Record<string, string> = { '+': 'added', '-': 'removed', ' ': 'context', '@': 'hunk' }

export function ToolDiff({ diff }: { diff: Diff }) {
  return (
    <pre className="chat-tool-text chat-diff" aria-label="Diff">
      {diff.text.split('\n').map((line, i) => (
        <span key={i} data-line={LINE_KIND[line.charAt(0)] ?? 'heading'}>{line || ' '}</span>
      ))}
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
