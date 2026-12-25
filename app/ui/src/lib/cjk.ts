import { Tokenizer, type MarkedExtension, type Tokens } from 'marked'

/** Punctuation that only CJK text has. An address or a word ends there. */
export const CJK_MARKS = '\\u2014\\u2018-\\u201d\\u2026\\u3001-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65'

const CJK_MARK = new RegExp(`[${CJK_MARKS}]`)
const CJK_EDGE = new RegExp(`^[${CJK_MARKS}]|[${CJK_MARKS}]$`)
const CJK = new RegExp(`[${CJK_MARKS}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]`, 'u')
const MARK_EDGE = /^[\p{P}\p{S}]|[\p{P}\p{S}]$/u

/** `**` does not end a bold text between punctuation and a letter, which CJK writes with no
 * space: `**重要（注意）**后面`. */
const STRONG = /^\*\*(?![\s*])((?:`[^`]*`|\\[\s\S]|\*(?!\*)|[^`*\\])+?)\*\*(?!\*)/
const DELETED = /^~~(?![\s~])((?:`[^`]*`|\\[\s\S]|~(?!~)|[^`~\\])+?)~~(?!~)/

function edgeText(name: string, type: 'strong' | 'del', text: RegExp) {
  return {
    name,
    level: 'inline' as const,
    tokenizer(this: { lexer: { inlineTokens: (src: string) => Tokens.Generic[] } }, src: string) {
      const match = text.exec(src)
      if (!match) return undefined
      const [raw, inner] = match as unknown as [string, string]
      const isCjk = CJK_EDGE.test(inner) || (!/\s$/.test(inner) && MARK_EDGE.test(inner) && CJK.test(inner + src.slice(raw.length, raw.length + 1)))
      return isCjk ? { type, raw, text: inner, tokens: this.lexer.inlineTokens(inner) } : undefined
    },
  }
}

export const cjkMarkdown: MarkedExtension = {
  extensions: [edgeText('cjkStrong', 'strong', STRONG), edgeText('cjkDeleted', 'del', DELETED)],
  tokenizer: {
    url(src) {
      const end = src.search(CJK_MARK)
      return Tokenizer.prototype.url.call(this, end === -1 ? src : src.slice(0, end))
    },
  },
}

/** A full-width sign or letter as the ASCII one, each at its place. Not `！＇＾＄｜`: their ASCII
 * signs are operators of the file search. */
export const foldWidth = (text: string): string =>
  text.replace(/[\u3000\uff02\uff03\uff05\uff06\uff08-\uff3d\uff3f-\uff5b\uff5d\uff5e]/g, char =>
    (char === '\u3000' ? ' ' : String.fromCharCode(char.charCodeAt(0) - 0xfee0)))
