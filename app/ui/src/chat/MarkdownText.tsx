import { memo, useMemo } from 'react'
import { sanitizeHtml } from '../lib/sanitizeHtml'

export const MarkdownText = memo(function MarkdownText({ text, render, kind }: {
  text: string
  /** Must be stable, or each message is parsed again. */
  render: (text: string) => string
  kind?: 'assistant'
}) {
  const html = useMemo(() => sanitizeHtml(render(text)), [render, text])
  return <div className="markdown-preview chat-markdown" data-chat-kind={kind} dangerouslySetInnerHTML={{ __html: html }} />
})
