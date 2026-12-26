import { displayWidth } from 'yaco-cli/core/agent'

const CODE = /```(?:[\w-]+\s)?([^`]*)```|(?<!`)(`{1,2})(?!`)(.+?)(?<!`)\2(?!`)/g
const TABLE_RULE = /\|(?:\s*:?-{3,}:?\s*\|)+/g
const LINK = /!?\[([^[\]]*)\]\(\s*(?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\s*\)/g
/** Not `x**2 + y**2` or a glob: there both sides touch a letter or a slash. */
const BOLD = /(?<![\w/])\*\*(?=\S)([^*]*[^*\s])\*\*|\*\*(?=\S)([^*]*[^*\s])\*\*(?![\w/])/g
/** Not a glob or a product: words are inside, and nothing of a path or a name touches the stars. */
const EMPHASIS = /(?<![\w/*.])\*(?=\p{L})([^*]*[^*\s])\*(?![\w/*]|\.\w)/gu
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
    .replace(EMPHASIS, '$1')
    .replace(HEADING, '$1')
    .split('\0').map((part, i) => part + (code[i] ?? '')).join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Only ASCII, and no mark at the end: Chinese words can follow with no space. */
const URL_ADDRESS = /https?:\/\/(?:[\w.:%-]+@)?([\w.-]*\w(?::\d+)?)(?:[/?#](?:[\w\-.~:/?#[\]@!$&'(+=%]*[\w/=&#%~+-])?)?/g
const FILE_PATH = /(?<![\w./~@-])[\w.~@-]*\/(?:[\w.@-]+\/)*([\w.-]*\w\.[A-Za-z]\w*)/g

/** A voice spells each slash: only the site of an address, and the name of a file. */
export function shortNames(text: string): string {
  return text.replace(URL_ADDRESS, '$1').replace(FILE_PATH, '$1')
}

/** For a voice: no code blocks, and the cells of a table with a pause. */
export function speakable(text: string): string {
  const parts = shortNames(text).split('```')
  // With a fence missing, what is code is not known: read all of it.
  const prose = parts.filter((_, i) => i % 2 === 0 || parts.length % 2 === 0).join(' ')
  const rows = prose.replace(TABLE_RULE, '|')
  const spoken = rows === prose ? prose : rows.replace(/\s*\|[\s|]*/g, ', ')
  return withoutMarkdown(spoken)
}

/** By code points, so that no character is cut. */
export function clampText(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text
}

/** By the place that it takes: a Chinese character is as wide as two Latin ones. */
export function clampWidth(text: string, max: number): string {
  if (displayWidth(text) <= max) return text
  let cut = ''
  for (const char of text) {
    if (displayWidth(cut + char) > max - 1) break
    cut += char
  }
  return `${cut}…`
}
