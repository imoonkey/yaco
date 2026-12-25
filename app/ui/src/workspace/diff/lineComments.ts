import type { ParsedFileDiff } from '../../lib/parseDiff'

const QUOTED_LINES = 5
const QUOTED_LENGTH = 200

/** Of the file as it is now, as far as the diff shows them. */
function quote({ hunks }: ParsedFileDiff, from: number, to: number): string {
  const lines = hunks.flatMap(({ rows }) => rows.flatMap(row => (
    row.newLine === null || row.newLine < from || row.newLine > to ? [] : [row.kind === 'modified' ? row.newText : row.text]
  )))
  const shown = lines.length > QUOTED_LINES ? [...lines.slice(0, QUOTED_LINES), '...'] : lines
  return shown.map(line => `> ${line.trimEnd().slice(0, QUOTED_LENGTH)}\n`).join('')
}

export const rangeOf = (path: string, from: number, to: number) => `${path}:${from === to ? from : `${from}-${to}`}`

/** The agent can move the lines before it reads the comment, so their text goes with it. */
export const aboutLines = (parsed: ParsedFileDiff, from: number, to: number) =>
  `${rangeOf(parsed.path, from, to)}\n${quote(parsed, from, to)}`

export const countComments = (draft: string) => draft.match(/^\S.*:\d+(-\d+)?\n> /gm)?.length ?? 0
