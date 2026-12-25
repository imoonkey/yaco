import parseDiffLib from 'parse-diff'
import { pairChanges } from './wordDiff'
import type { DiffRow, RawChange } from './wordDiff'

export type { DiffRow, DiffSegment } from './wordDiff'

export type ChangeType = 'added' | 'modified' | 'deleted'

export type DiffHunk = {
  id: string
  type: ChangeType
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  anchorLine: number
  markedLines: number[]
  rows: DiffRow[]
  stats: { added: number; deleted: number; modified: number }
}

export type ParsedFileDiff = {
  path: string
  /** Of the file: 'added' and 'deleted' only when it is new or gone as a whole. */
  status: ChangeType
  mode: 'text' | 'binary'
  stats: { added: number; deleted: number; hunks: number }
  hunks: DiffHunk[]
}

export function parseDiff(diffText: string, filePath = ''): ParsedFileDiff {
  const file = parseDiffLib(diffText)[0]
  const chunks = file?.chunks ?? []
  const status: ChangeType = file?.to === '/dev/null' ? 'deleted' : file?.from === '/dev/null' ? 'added' : 'modified'

  // The word diff is slow for a large change.
  const WORD_DIFF_LINE_THRESHOLD = 500
  const changedLineCount = chunks.flatMap(chunk => chunk.changes)
    .filter(({ type, content }) => type !== 'normal' && !content.startsWith('\\')).length
  const skipWordDiff = changedLineCount > WORD_DIFF_LINE_THRESHOLD

  let totalAdded = 0
  let totalDeleted = 0

  const hunks: DiffHunk[] = chunks.map(chunk => {
    const changes = chunk.changes
      .filter(({ content }) => !content.startsWith('\\'))
      .map((change): RawChange => ({ ...change, content: change.content.slice(1), ...(change.type === 'del' && { ln1: change.ln }) }))
    const rows = pairChanges(changes, skipWordDiff)

    const stats = { added: 0, deleted: 0, modified: 0 }
    for (const row of rows) {
      if (row.kind === 'added') stats.added++
      else if (row.kind === 'deleted') stats.deleted++
      else if (row.kind === 'modified') stats.modified++
    }

    totalAdded += stats.added + stats.modified
    totalDeleted += stats.deleted + stats.modified

    const hasAdd = stats.added > 0 || stats.modified > 0
    const hasDel = stats.deleted > 0 || stats.modified > 0
    let type: ChangeType
    if (hasAdd && hasDel) type = 'modified'
    else if (hasDel) type = 'deleted'
    else type = 'added'

    const markedLines = rows.flatMap(row => (row.kind === 'added' || row.kind === 'modified' ? [row.newLine] : []))
    const afterDeletion = rows.find((row, i) => row.kind === 'context' && rows[i - 1]?.kind === 'deleted')
    const anchorLine = markedLines[0] ?? afterDeletion?.newLine ?? chunk.newStart + chunk.newLines

    return {
      id: `${chunk.oldStart}:${chunk.oldLines}:${chunk.newStart}:${chunk.newLines}`,
      type,
      header: chunk.content,
      oldStart: chunk.oldStart,
      oldLines: chunk.oldLines,
      newStart: chunk.newStart,
      newLines: chunk.newLines,
      anchorLine,
      markedLines,
      rows,
      stats,
    }
  })

  return {
    path: filePath,
    status,
    mode: file && chunks.length === 0 && /^Binary files /m.test(diffText) ? 'binary' : 'text',
    stats: { added: totalAdded, deleted: totalDeleted, hunks: hunks.length },
    hunks,
  }
}
