// Markdown of an agent message → HTML that is safe to inject.
//
// Agent text can quote fetched web pages, so it is untrusted. The HTML tokenizers
// are off: a tag in the source is ordinary text and is escaped like any other. An
// image would load a URL that the text chose, so it is drawn as a link.
import { Marked, Renderer, type Tokens } from 'marked'
import { escapeHtml, renderCodeBlock } from '../workspace/markdown'

const ALLOWED_LINK = /^(https?:\/\/|mailto:)/i

/** Wrap `label` (HTML) in a link, or leave it alone when `href` is not an absolute
 *  URL of an allowed scheme: a file path has no page to open. */
function linkTo(href: string, label: string): string {
  if (!ALLOWED_LINK.test(href)) return label
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
}

const marked = new Marked({
  breaks: true,
  tokenizer: {
    html: () => undefined,
    tag: () => undefined,
  },
  renderer: {
    html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
    code: ({ text, lang }: Tokens.Code) => renderCodeBlock(text, lang),
    link({ href, tokens }: Tokens.Link) {
      return linkTo(href, this.parser.parseInline(tokens))
    },
    image: ({ href, text }: Tokens.Image) => linkTo(href, escapeHtml(text || href)),
    table(token: Tokens.Table) {
      return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>`
    },
  },
})

export function renderChatMarkdown(text: string): string {
  try {
    return marked.parse(text, { async: false })
  } catch {
    // The parser recurses, and deep enough nesting exhausts the stack. One message
    // must not take the pane down with it.
    return `<pre><code>${escapeHtml(text)}</code></pre>`
  }
}
