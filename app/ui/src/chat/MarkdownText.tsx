import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { offerWraps } from './wrapOffer'

export const MarkdownText = memo(function MarkdownText({ text, render, kind }: {
  text: string
  /** Must be stable, or each message is parsed again. */
  render: (text: string) => string
  kind?: 'assistant'
}) {
  const html = useMemo(() => sanitizeHtml(render(text)), [render, text])
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => offerWraps(ref.current!), [html])
  return <div ref={ref} className="markdown-preview chat-markdown" data-chat-kind={kind} dangerouslySetInnerHTML={{ __html: html }} />
})
