// The scrolling transcript. The scroller is a reversed column, so the browser
// itself holds the bottom: new items need no scroll, and an older page added at the
// top moves nothing. No scroll or touch handler writes `scrollTop` — that would end
// the momentum of a touch scroll on iOS. Only taps do.
import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, Image, X } from 'lucide-react'
import { renderChatMarkdown } from './chatMarkdown'
import { ImageStrip } from './ImageStrip'
import { ToolGroup, type Disclosures } from './ToolGroup'
import { IMAGE_MARK, isCommand, toBlocks, visibleTail, type ChatPage, type FrozenTail, type MessageItem, type SentMessage } from './transcript'

/** Within this distance the user is at the bottom and follows the tail. */
const BOTTOM_PX = 32
/** How far above the viewport the older pages start to load. */
const OLDER_MARGIN = '800px 0px 0px 0px'

export interface MessageListProps {
  page: ChatPage
  sent: SentMessage[]
  /** The agent is at work, so a queued message still waits. */
  busy: boolean
  /** The start of what is loaded is near: older pages are wanted while this holds. */
  onNearStart: (near: boolean) => void
  onDismiss: (id: number) => void
}

/** Key it by the epoch of the transcript: scroll, freeze and open rows are those of
 *  one content. */
export function MessageList({ page, sent, busy, onNearStart, onDismiss }: MessageListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const olderRef = useRef<HTMLDivElement>(null)
  const [frozen, setFrozen] = useState<FrozenTail | null>(null)
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set())
  const tail = useMemo(() => visibleTail(page, sent, frozen), [page, sent, frozen])
  const blocks = useMemo(() => toBlocks(tail.items), [tail.items])
  const hasOlder = page.start > 0

  const disclosures: Disclosures = {
    open: openRows,
    set: (ids, open) => setOpenRows(rows => {
      const next = new Set(rows)
      for (const id of ids) {
        if (open) next.add(id)
        else next.delete(id)
      }
      return next
    }),
  }

  const onScroll = () => {
    const atBottom = scrollerRef.current!.scrollTop > -BOTTOM_PX
    if (atBottom === !frozen) return
    setFrozen(atBottom ? null : { end: page.end, sent })
  }

  const jumpToEnd = () => {
    flushSync(() => setFrozen(null))
    scrollerRef.current!.scrollTop = 0
  }

  useEffect(() => {
    if (!hasOlder) return
    const observer = new IntersectionObserver(
      entries => onNearStart(entries.at(-1)!.isIntersecting),
      { root: scrollerRef.current, rootMargin: OLDER_MARGIN },
    )
    observer.observe(olderRef.current!)
    return () => {
      observer.disconnect()
      onNearStart(false)
    }
  }, [hasOlder, onNearStart])

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollerRef}
        data-testid="chat-scroller"
        className="chat-scroller h-full flex flex-col-reverse overflow-y-auto overflow-x-hidden"
        onScroll={onScroll}
        onClick={(e) => holdDisclosure(e, scrollerRef.current!)}
      >
        <div className="chat-column flex flex-col gap-3 px-3 py-3 mb-auto">
          {hasOlder && (
            <div ref={olderRef} className="text-center text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
              Loading earlier messages…
            </div>
          )}
          {blocks.map(block => (
            <div key={block.key} className="chat-block">
              {block.kind === 'tools'
                ? <ToolGroup calls={block.calls} disclosures={disclosures} />
                : <Message item={block.item} />}
            </div>
          ))}
          {tail.sent.map(message => !message.seen && <SentBubble key={message.id} message={message} waits={busy && message.queued} onDismiss={onDismiss} />)}
          {blocks.length === 0 && tail.sent.length === 0 && !hasOlder && (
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

/** A disclosure opens downward, but the scroller holds the bottom, so everything from
 *  the tapped row up would jump by the height of what it opened. Hold the row. */
function holdDisclosure(e: MouseEvent, scroller: HTMLElement): void {
  const row = (e.target as Element).closest('[data-disclosure] > [aria-expanded]')
  if (!row) return
  const before = row.getBoundingClientRect().top
  // The click handler of the row has run; draw its result now, to measure it.
  flushSync(() => {})
  scroller.scrollTop += row.getBoundingClientRect().top - before
}

const Message = memo(function Message({ item }: { item: MessageItem }) {
  switch (item.kind) {
    case 'user':
      return <div className="chat-bubble" data-chat-kind="user"><UserText text={item.text} /></div>
    case 'assistant':
      return <AssistantText text={item.text} />
    case 'notice':
      return <div className="chat-notice" data-chat-kind="notice">{item.text}</div>
    case 'recap':
      return <div className="chat-recap" data-chat-kind="recap"><span aria-hidden="true">※ </span><b>Recap</b> <i>{item.text}</i></div>
    case 'interrupted':
      return <div className="chat-notice" data-chat-kind="interrupted">Interrupted</div>
  }
})

/** The log has a mark in the text where an image was. */
function UserText({ text }: { text: string }) {
  return text.split(IMAGE_MARK).map((part, i) => (i % 2 === 0
    ? part
    : <span key={i} className="chat-image-mark"><Image size={12} aria-hidden="true" />{part.slice(1, -1)}</span>))
}

const AssistantText = memo(function AssistantText({ text }: { text: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text])
  return <div className="markdown-preview chat-markdown" data-chat-kind="assistant" dangerouslySetInnerHTML={{ __html: html }} />
})

function SentBubble({ message, waits, onDismiss }: { message: SentMessage; waits: boolean; onDismiss: (id: number) => void }) {
  const unconfirmed = message.state === 'unconfirmed'
  const hint = [
    message.state === 'pending' && waits && 'Queued',
    !unconfirmed && isCommand(message) && 'Menus open in Terminal',
  ].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col items-end gap-1" data-testid="chat-sent" data-state={message.state}>
      <ImageStrip images={message.images ?? []} />
      {message.text.trim() && <div className="chat-bubble" style={{ opacity: 0.6 }}>{message.text}</div>}
      {unconfirmed && (
        <div className="flex items-center gap-1 text-ui-sm" style={{ color: 'var(--sol-text)' }}>
          {isCommand(message) ? 'Sent. See Terminal for the result.' : 'Not confirmed. Check Terminal.'}
          <button type="button" aria-label="Dismiss message" className="p-1 cursor-pointer" onClick={() => onDismiss(message.id)}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
      {hint && <div className="text-ui-sm" style={{ color: 'var(--sol-text)' }}>{hint}</div>}
    </div>
  )
}
