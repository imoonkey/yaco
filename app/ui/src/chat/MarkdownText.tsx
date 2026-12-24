// Markdown of the agent. A long list draws again for each new item, but parses only new text.
import { memo, useMemo } from 'react'
import { sanitizeHtml } from '../lib/sanitizeHtml'

export const MarkdownText = memo(function MarkdownText({ text, render, kind }: {
  text: string
  /** Of `chatMarkdown`, stable. */
  render: (text: string) => string
  kind?: 'assistant'
}) {
  const html = useMemo(() => sanitizeHtml(render(text)), [render, text])
  return <div className="markdown-preview chat-markdown" data-chat-kind={kind} dangerouslySetInnerHTML={{ __html: html }} />
})
