const CODE = /```(?:[\w-]+\s)?([^`]*)```|(?<!`)(`{1,2})(?!`)(.+?)(?<!`)\2(?!`)/g
const TABLE_RULE = /\|(?:\s*:?-{3,}:?\s*\|)+/g
const LINK = /!?\[([^[\]]*)\]\(\s*(?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\s*\)/g
/** Not `x**2 + y**2` or a glob: there both sides touch a letter or a slash. */
const BOLD = /(?<![\w/])\*\*(?=\S)([^*]*[^*\s])\*\*|\*\*(?=\S)([^*]*[^*\s])\*\*(?![\w/])/g
const HEADING = /(^|\s)#{1,6}\s+/g

/** The words of an answer in one line, for a place that shows Markdown raw. Code stays as it is. */
export function withoutMarkdown(text: string): string {
  const code: string[] = []
  const words = text.replaceAll('\0', '').replace(CODE, (_, block?: string, _ticks?: string, span?: string) => {
    code.push((block ?? span ?? '').trim())
    return '\0'
  })
  const rows = words.replace(TABLE_RULE, ' ')
  return (rows === words ? words : rows.replaceAll('|', ' '))
    .replace(LINK, '$1')
    .replace(BOLD, '$1$2')
    .replace(HEADING, '$1')
    .split('\0').map((part, i) => part + (code[i] ?? '')).join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/** By code points, so that no character is cut. */
export function clampText(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text
}
