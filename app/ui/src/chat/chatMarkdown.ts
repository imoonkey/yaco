// Agent text can quote web pages, so it is untrusted: the HTML tokenizers are off, and an image,
// which would load a URL that the text chose, is drawn as a link.
import { Marked, Renderer, type Tokens } from 'marked'
import { cjkMarkdown } from '../lib/cjk'
import { decodeHref, escapeHtml, renderCodeBlock } from '../workspace/markdown'
import { diffLineKind } from './diffLine'
import { fileRef, folderIn, type ChatPlace } from './filePaths'

const ALLOWED_LINK = /^(https?:\/\/|mailto:)/i

const WRAP_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M3 12h15a3 3 0 1 1 0 6h-4M3 18h7"/><path d="m16 16-2 2 2 2"/></svg>'
const COPY_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'

function diffBlock(text: string): string {
  const lines = text.split(/(?<=\n)/)
  // One of them alone is a line that was removed or added, for example a comment in SQL.
  const isHead = (i: number) => !!lines[i]?.startsWith('--- ') && !!lines[i + 1]?.startsWith('+++ ')
  const kindOf = (line: string, i: number) => (isHead(i) || isHead(i - 1) ? 'heading' : diffLineKind(line))
  return `<pre><code class="chat-diff">${lines.map((line, i) => `<span data-line="${kindOf(line, i)}">${escapeHtml(line)}</span>`).join('')}</code></pre>`
}

const LONG_CELL = 24

/** In half widths: a Chinese character takes two. */
const widthOf = (text: string): number => text.replace(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g, 'xx').length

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
    const target = decodeHref(href)
    const shown = escapeHtml(target)
    return fileControl(target, label) ?? (label === shown ? label : `${label} (${shown})`)
  }

  const marked = new Marked(cjkMarkdown, {
    breaks: true,
    tokenizer: {
      html: () => undefined,
      tag: () => undefined,
    },
    renderer: {
      html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
      code: ({ text, lang }: Tokens.Code) =>
        `<div class="chat-code">${lang === 'diff' || lang === 'patch' ? diffBlock(text) : renderCodeBlock(text, lang)}<button type="button" class="chat-copy" data-wrap aria-label="Wrap lines" aria-pressed="false" hidden>${WRAP_ICON}</button><button type="button" class="chat-copy" data-copy aria-label="Copy code">${COPY_ICON}</button></div>`,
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
      tablecell(token: Tokens.TableCell) {
        const cell = Renderer.prototype.tablecell.call(this, token)
        return widthOf(cell.replace(/<[^>]*>/g, '').trim()) > LONG_CELL ? cell.replace(/^<t[hd]/, '$& class="chat-long-cell"') : cell
      },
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
