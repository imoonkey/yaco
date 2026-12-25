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

/** Above the start of an answer at the end of the draft: below it, the comment would be the answer. */
export function withComment(draft: string, comment: string): string {
  const open = /(?:^|\n)(> .*\nMy answer:\s*)$/.exec(draft)?.[1] ?? ''
  return [draft.slice(0, draft.length - open.length).trimEnd(), comment, open].filter(Boolean).join('\n\n')
}

export const countComments = (draft: string) => draft.match(/^\S.*:\d+(-\d+)?\n> /gm)?.length ?? 0
