import { Tokenizer, type MarkedExtension, type TokenizerAndRendererExtension } from 'marked'

/** Punctuation that only CJK text has. An address or a word ends there. Not `々〆〇`, which are letters. */
export const CJK_MARKS = '\\u2014\\u2018-\\u201d\\u2026\\u3001-\\u3003\\u3008-\\u3020\\u3030\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65'

const CJK_MARK = new RegExp(`[${CJK_MARKS}]`)
const CJK_EDGE = new RegExp(`^[${CJK_MARKS}]|[${CJK_MARKS}]$`)
const CJK = new RegExp(`[${CJK_MARKS}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]`, 'u')
const MARK_EDGE = /^[\p{P}\p{S}]|[\p{P}\p{S}]$/u

/** What can hold a `**` or a `~~` that is no mark: an escape, code, or the address of a link. */
const PARTS = /\\[\s\S]|`+|\]\((?:[^()\\]|\\[\s\S]|\([^()]*\))*\)|\*+|~+/g

function closingAt(src: string, mark: string): number {
  PARTS.lastIndex = mark.length
  for (let part = PARTS.exec(src); part; part = PARTS.exec(src)) {
    const [text] = part
    if (text[0] === '`') {
      const runs = /`+/g
      runs.lastIndex = PARTS.lastIndex
      let end = runs.exec(src)
      while (end && end[0] !== text) end = runs.exec(src)
      if (end) PARTS.lastIndex = runs.lastIndex
    } else if (text === mark) return part.index
    else if (text[0] === mark[0] && text.length > 1) return -1
  }
  return -1
}

/** Markdown does not end a bold text between punctuation and a letter, which CJK writes with no
 * space: `**重要（注意）**后面`. */
function besideCjk(inner: string, next: string): boolean {
  if (inner === '' || /^\s|\s$/.test(inner)) return false
  const isGlob = inner.startsWith('/') && (inner.endsWith('/') || next === '/')
  return !isGlob && (CJK_EDGE.test(inner) || (MARK_EDGE.test(inner) && CJK.test(inner + next)))
}

const emphasis = (type: 'strong' | 'del', mark: string): TokenizerAndRendererExtension => ({
  name: `cjk-${type}`,
  level: 'inline',
  tokenizer(src) {
    if (!src.startsWith(mark) || src[mark.length] === mark[0]) return undefined
    const end = closingAt(src, mark)
    if (end === -1) return undefined
    const text = src.slice(mark.length, end)
    const raw = src.slice(0, end + mark.length)
    return besideCjk(text, src.charAt(raw.length)) ? { type, raw, text, tokens: this.lexer.inlineTokens(text) } : undefined
  },
})

export const cjkMarkdown: MarkedExtension = {
  extensions: [emphasis('strong', '**'), emphasis('del', '~~')],
  tokenizer: {
    url(src) {
      const read = (text: string) => Tokenizer.prototype.url.call(this, text)
      const link = read(src)
      const end = link ? link.raw.search(CJK_MARK) : -1
      return end === -1 ? link : read(src.slice(0, end))
    },
  },
}

/** A full-width sign or letter as the ASCII one, each at its place. Not `！＇＾＄｜`: their ASCII
 * signs are operators of the file search. */
export const foldWidth = (text: string): string =>
  text.replace(/[\u3000\uff02\uff03\uff05\uff06\uff08-\uff3d\uff3f-\uff5b\uff5d\uff5e]/g, char =>
    (char === '\u3000' ? ' ' : String.fromCharCode(char.charCodeAt(0) - 0xfee0)))
