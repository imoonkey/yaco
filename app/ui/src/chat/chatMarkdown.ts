// Agent text can quote web pages, so it is untrusted: the HTML tokenizers are off, and an image,
// which would load a URL that the text chose, is drawn as a link.
import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked'
import { escapeHtml, renderCodeBlock } from '../workspace/markdown'
import { fileRef, folderIn, type ChatPlace } from './filePaths'

const ALLOWED_LINK = /^(https?:\/\/|mailto:)/i

const COPY_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'

/** `**` does not end a bold text between punctuation and a letter, which CJK writes with no
 * space: `**重要（注意）**后面`. */
const EDGE_STRONG = /^\*\*(?![\s*])((?:`[^`]*`|\\[\s\S]|\*(?!\*)|[^`*\\])+?)\*\*(?!\*)/
const CJK_MARK = '[\\u2014\\u2018-\\u201d\\u2026\\u3001-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65]'
const CJK_EDGE = new RegExp(`^${CJK_MARK}|${CJK_MARK}$`)

const cjkStrong: TokenizerAndRendererExtension = {
  name: 'cjkStrong',
  level: 'inline',
  tokenizer(src) {
    const match = EDGE_STRONG.exec(src)
    if (!match || !CJK_EDGE.test(match[1]!)) return undefined
    return { type: 'strong', raw: match[0], text: match[1]!, tokens: this.lexer.inlineTokens(match[1]!) }
  },
}

function decoded(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href // A `%` of the path itself.
  }
}

export function chatMarkdown(place: ChatPlace | undefined, folder?: string | null): (text: string) => string {
  /** Inside the label of a link, where another control cannot be. */
  let inLabel = false

  function fileControl(text: string, label: string): string | null {
    const file = place === undefined || inLabel ? null : fileRef(place, folderIn(place, folder), text)
    if (!file) return null
    const from = file.folder === undefined ? '' : ` data-folder="${escapeHtml(file.folder)}"`
    const line = file.line === undefined ? '' : ` data-line="${file.line}"`
    return `<a href="#" role="button" class="chat-path" data-path="${escapeHtml(file.name)}"${from}${line}>${label}</a>`
  }

  function linkTo(href: string, label: string): string {
    if (ALLOWED_LINK.test(href)) return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    const target = decoded(href)
    const shown = escapeHtml(target)
    return fileControl(target, label) ?? (label === shown ? label : `${label} (${shown})`)
  }

  const marked = new Marked({
    breaks: true,
    extensions: [cjkStrong],
    tokenizer: {
      html: () => undefined,
      tag: () => undefined,
    },
    renderer: {
      html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
      code: ({ text, lang }: Tokens.Code) =>
        `<div class="chat-code">${renderCodeBlock(text, lang)}<button type="button" class="chat-copy" data-copy aria-label="Copy code">${COPY_ICON}</button></div>`,
      codespan({ text }: Tokens.Codespan) {
        const label = `<code>${escapeHtml(text)}</code>`
        return fileControl(text, label) ?? label
      },
      link({ href, tokens }: Tokens.Link) {
        inLabel = true
        const label = this.parser.parseInline(tokens)
        inLabel = false
        return linkTo(href, label)
      },
      image: ({ href, text }: Tokens.Image) => linkTo(href, escapeHtml(text || href)),
      table(token: Tokens.Table) {
        return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>`
      },
    },
  })

  return (text) => {
    try {
      return marked.parse(text, { async: false })
    } catch {
      // The parser recurses, and deep nesting exhausts the stack. One message must not take the
      // pane down with it.
      inLabel = false
      return `<pre><code>${escapeHtml(text)}</code></pre>`
    }
  }
}
