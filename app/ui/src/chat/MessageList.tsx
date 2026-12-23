// The scrolling transcript. The scroller is a reversed column, so the browser
// itself holds the bottom: new items need no scroll, and an older page added at the
// top moves nothing. No scroll or touch handler writes `scrollTop` — that would end
// the momentum of a touch scroll on iOS. Only taps do.
import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, X } from 'lucide-react'
import { renderChatMarkdown } from './chatMarkdown'
import { ToolGroup } from './ToolGroup'
import { toBlocks, visibleTail, type ChatBlock, type ChatPage, type FrozenTail, type SentMessage } from './transcript'

/** Within this distance the user is at the bottom and follows the tail. */
const BOTTOM_PX = 32
/** How far above the viewport the next older page starts to load. */
const OLDER_MARGIN = '800px 0px 0px 0px'

export interface MessageListProps {
  page: ChatPage
  open: SentMessage[]
  loadingOlder: boolean
  onLoadOlder: () => void
  onDismiss: (id: number) => void
}

export function MessageList({ page, open, loadingOlder, onLoadOlder, onDismiss }: MessageListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const olderRef = useRef<HTMLDivElement>(null)
  const [frozen, setFrozen] = useState<FrozenTail | null>(null)
  const tail = useMemo(() => visibleTail(page, open, frozen), [page, open, frozen])
  const blocks = useMemo(() => toBlocks(tail.items), [tail.items])

  const onScroll = () => {
    const atBottom = scrollerRef.current!.scrollTop > -BOTTOM_PX
    if (atBottom === !tail.frozen) return
    setFrozen(atBottom ? null : { logId: page.logId, end: page.end, open })
  }

  const jumpToEnd = () => {
    flushSync(() => setFrozen(null))
    scrollerRef.current!.scrollTop = 0
  }

  // Observed again for each page: one that added no items leaves the sentinel in
  // view, and an observer reports only changes.
  useEffect(() => {
    if (page.start === 0 || loadingOlder) return
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) onLoadOlder() },
      { root: scrollerRef.current, rootMargin: OLDER_MARGIN },
    )
    observer.observe(olderRef.current!)
    return () => observer.disconnect()
  }, [page.start, loadingOlder, onLoadOlder])

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollerRef}
        data-testid="chat-scroller"
        className="chat-scroller h-full flex flex-col-reverse overflow-y-auto overflow-x-hidden"
        onScroll={onScroll}
        onClick={(e) => keepDisclosureInView(e, scrollerRef.current!)}
      >
        <div className="chat-column flex flex-col gap-3 px-3 py-3 mb-auto">
          {page.start > 0 && (
            <div ref={olderRef} className="text-center text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
              Loading earlier messages…
            </div>
          )}
          {blocks.map(block => (
            <div key={block.key} className="chat-block"><Block block={block} /></div>
          ))}
          {tail.open.map(message => <SentBubble key={message.id} message={message} onDismiss={onDismiss} />)}
          {blocks.length === 0 && tail.open.length === 0 && page.start === 0 && (
            <p className="py-8 text-center text-ui-lg" style={{ color: 'var(--sol-text)' }}>No messages yet</p>
          )}
        </div>
      </div>
      {tail.hasNew && (
        <button
          type="button"
          onClick={jumpToEnd}
          className="chat-pill absolute left-1/2 -translate-x-1/2 bottom-3 inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-ui-md font-medium cursor-pointer"
        >
          New messages <ArrowDown size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

/** A disclosure grows downward, but the scroller holds the bottom, so the row that
 *  was tapped would jump up by the height of what it opened. Put the row back where
 *  it was, or as far up as it takes to show what it opened. */
function keepDisclosureInView(e: MouseEvent, scroller: HTMLElement): void {
  const row = (e.target as Element).closest('[aria-expanded]')
  const box = row?.closest('[data-disclosure]')
  if (!row || !box) return
  const view = scroller.getBoundingClientRect()
  const before = row.getBoundingClientRect().top
  // The click handler of the row has run; draw its result now, to measure it.
  flushSync(() => {})
  const after = row.getBoundingClientRect().top
  const overflow = Math.max(0, before + box.getBoundingClientRect().height - view.bottom)
  const target = Math.min(before, Math.max(view.top, before - overflow))
  scroller.scrollTop += after - target
}

const Block = memo(function Block({ block }: { block: ChatBlock }) {
  if (block.kind === 'tools') return <ToolGroup calls={block.calls} />
  const { item } = block
  switch (item.kind) {
    case 'user':
      return <div className="chat-bubble" data-chat-kind="user">{item.text}</div>
    case 'assistant':
      return <AssistantText text={item.text} />
    case 'notice':
      return <div className="chat-notice" data-chat-kind="notice">{item.text}</div>
    case 'interrupted':
      return <div className="chat-notice" data-chat-kind="interrupted">Interrupted</div>
  }
}, (a, b) => a.block.key === b.block.key && a.block.kind === 'message' && b.block.kind === 'message')

const AssistantText = memo(function AssistantText({ text }: { text: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text])
  return <div className="markdown-preview chat-markdown" data-chat-kind="assistant" dangerouslySetInnerHTML={{ __html: html }} />
})

function SentBubble({ message, onDismiss }: { message: SentMessage; onDismiss: (id: number) => void }) {
  const unconfirmed = message.state === 'unconfirmed'
  return (
    <div className="flex flex-col items-end gap-1" data-testid="chat-sent" data-state={message.state}>
      <div className="chat-bubble" style={{ opacity: 0.6 }}>{message.text}</div>
      {unconfirmed && (
        <div className="flex items-center gap-1 text-ui-sm" style={{ color: 'var(--sol-text)' }}>
          Not confirmed. Check Terminal.
          <button type="button" aria-label="Dismiss message" className="p-1 cursor-pointer" onClick={() => onDismiss(message.id)}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
      {!unconfirmed && message.text.startsWith('/') && (
        <div className="text-ui-sm" style={{ color: 'var(--sol-text)' }}>Menus open in Terminal</div>
      )}
    </div>
  )
}
