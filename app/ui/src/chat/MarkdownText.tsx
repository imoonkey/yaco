import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { sanitizeHtml } from '../lib/sanitizeHtml'

export const MarkdownText = memo(function MarkdownText({ text, render, kind }: {
  text: string
  /** Must be stable, or each message is parsed again. */
  render: (text: string) => string
  kind?: 'assistant'
}) {
  const html = useMemo(() => sanitizeHtml(render(text)), [render, text])
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const wraps = [...ref.current!.querySelectorAll<HTMLElement>('[data-wrap]')]
    if (wraps.length === 0) return
    const offer = () => {
      const isWide = wraps.map(wrap => wrap.parentElement!.hasAttribute('data-wrapped') || overflows(wrap.parentElement!.querySelector('pre')!))
      wraps.forEach((wrap, i) => { wrap.hidden = !isWide[i] })
    }
    offer()
    const observer = new ResizeObserver(offer)
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [html])

  return <div ref={ref} className="markdown-preview chat-markdown" data-chat-kind={kind} dangerouslySetInnerHTML={{ __html: html }} />
})

const overflows = (el: HTMLElement): boolean => el.scrollWidth > el.clientWidth
