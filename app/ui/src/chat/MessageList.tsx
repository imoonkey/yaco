// The scroller is a reversed column, so the browser itself holds the bottom. No scroll or touch
// handler writes `scrollTop`: that would end the momentum of a touch scroll on iOS.
import { Fragment, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, Copy, X } from 'lucide-react'
import { chatImageUrl, uploadUrl, type ChatLogRef } from '../hooks/useApi'
import { AgentText } from './AgentText'
import { AsyncQuestion } from './AsyncQuestion'
import { chatMarkdown } from './chatMarkdown'
import { formatDuration } from './duration'
import type { ChatPlace, FileRef } from './filePaths'
import { ImageStrip } from './ImageStrip'
import type { LiveText } from './live'
import type { ChatPeers } from './useChatPeers'
import { MarkdownText } from './MarkdownText'
import { NoticeText } from './NoticeText'
import { PromptBar } from './PromptBar'
import { isUserPrompt } from './promptNav'
import { SubagentGroup, type SubagentRows } from './SubagentGroup'
import { foldSubagents } from './subagents'
import { SubagentView } from './SubagentView'
import { ToolGroup, type Disclosures } from './ToolGroup'
import { blocksIn, isCommand, lastFolder, liveItems, NEWEST, openQuestion, openTurnStart, SPAN_STEP, spanAround, textAboveChoices, toBlocks, visibleItems, visibleTail, withoutLastMarks, type ChatBlock, type FrozenTail, type MessageItem, type SentMessage, type Span, type Transcript } from './transcript'
import { clockTime, fullTime, shortTime } from './time'
import { foldTurns, turnFoldId, type ChatRow } from './turnFold'
import { TurnFoldRow } from './TurnFoldRow'
import { copy, holdDisclosure, runTextControl } from './textControls'
import { LIVE_ANSWER, usePromptNav } from './usePromptNav'
import { useReadingPlace } from './useReadingPlace'
import { UserText } from './UserText'
import { WorkingLine, type Work } from './WorkingLine'

const BOTTOM_PX = 32
const OLDER_MARGIN = '800px 0px 0px 0px'
/** Without a scroll event for so long, the momentum of a touch scroll has ended. */
const SCROLL_REST_MS = 100

export interface MessageListHandle {
  jumpToEnd: () => void
}

export interface MessageListProps {
  ref?: Ref<MessageListHandle>
  handle: string
  placeKey?: string
  /** The subagent whose transcript this is. */
  agent?: string
  promptsTitle?: string
  page: Transcript
  sent: SentMessage[]
  preview: LiveText | null
  busy: boolean
  turnOpen: boolean
  work: Work | null
  running: ReadonlySet<string>
  process?: string
  visible: boolean
  openAgent: string | null
  onOpenAgent: (id: string | null) => void
  /** Absent when the files cannot open: a path is then text. Must be stable. */
  place?: ChatPlace
  onOpenFile: (file: FileRef) => void
  /** Must be stable. */
  peers?: ChatPeers
  onNearStart: (near: boolean) => void
  onWantAll: (want: boolean) => void
  onDismiss: (id: number) => void
  /** All messages that wait come back into the draft. */
  onEditWaiting: (() => void) | null
  onAnswer: ((text: string) => void) | null
}

/** Key it by the epoch of the transcript: scroll, freeze and open rows are those of one content. */
export function MessageList({ ref, handle, agent, placeKey = handle, promptsTitle = 'Your prompts', page, sent, preview, busy, turnOpen, work, running, process, visible, openAgent, onOpenAgent, place, onOpenFile, peers, onNearStart, onWantAll, onDismiss, onEditWaiting, onAnswer }: MessageListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const olderRef = useRef<HTMLDivElement>(null)
  const { place: kept, leaveAt } = useReadingPlace(placeKey, page, scrollerRef)
  const [frozen, setFrozen] = useState<FrozenTail | null>(kept?.frozen ?? null)
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(kept?.openRows ?? new Set())
  useEffect(() => leaveAt(frozen, openRows), [leaveAt, frozen, openRows])
  const span = frozen?.span ?? NEWEST
  const showsEnd = span.to === 0
  const setSpan = useCallback((next: (span: Span) => Span) => setFrozen(held => held && { ...held, span: next(held.span ?? NEWEST) }), [])
  const items = useMemo(() => visibleItems(page.items, frozen?.end), [page.items, frozen?.end])
  const tail = useMemo(() => visibleTail(page, sent, preview, frozen), [page, sent, preview, frozen])
  // It stays in what the user reads, but an answer that is not shown yet closes it.
  const asked = useMemo(() => openQuestion(items), [items])
  const stillOpen = useMemo(() => asked !== null && openQuestion(page.items)?.key === asked.key, [asked, page.items])
  const hasOlder = page.start > 0
  const renderIn = useMemo(() => rendererByFolder(place), [place])
  const log = useMemo(() => (page.logId === null ? null : { handle, logId: page.logId, agent }), [handle, page.logId, agent])
  const pendingFrom = turnOpen ? openTurnStart(page.items) : Infinity

  // From all that is loaded: a row changes also while the user reads above.
  const agents = useMemo(() => foldSubagents(page.items, { process, running, pendingFrom }), [page.items, process, running, pendingFrom])
  const workingNow = useMemo(() => new Set([...agents.values()].filter(({ state }) => state === 'running').map(({ callId }) => callId)), [agents])
  const working = frozen?.working ?? workingNow
  const rows = useMemo(() => foldTurns(toBlocks(items, page.items), working, hasOlder), [items, page.items, working, hasOlder])
  const drawn = useMemo(() => blocksIn(rows, span), [rows, span])
  const hasUndrawn = rows.length > span.from
  const subagents: SubagentRows = useMemo(
    () => ({ handle, agents, active: visible && openAgent === null, onOpen: onOpenAgent }), [handle, agents, visible, openAgent, onOpenAgent],
  )

  const setRows = useCallback((ids: string[], open: boolean) => setOpenRows((held) => {
    const next = new Set(held)
    for (const id of ids) {
      if (open) next.add(id)
      else next.delete(id)
    }
    return next
  }), [])
  const disclosures: Disclosures = useMemo(() => ({ open: openRows, set: setRows }), [openRows, setRows])

  const prompts = useMemo(() => liveItems(page.items).filter(isUserPrompt), [page.items])
  const nav = usePromptNav({
    scrollerRef, prompts, drawn: tail, showsEnd, hasOlder, onWantAll,
    freezeAt: (key, opensTurn) => {
      if (key === LIVE_ANSWER) return flushSync(() => setFrozen(held => held ?? { end: page.end, sent, preview, working }))
      const all = foldTurns(toBlocks(visibleItems(page.items, page.end), page.items), workingNow, hasOlder)
      const opened = opensTurn && turnFoldId(all, key)
      const around = spanAround(all, key)
      if (!around) return
      flushSync(() => {
        if (opened) setRows([opened], true)
        setFrozen(held => (
          { end: page.end, sent, preview, working: workingNow, laidFrom: Math.min(Number.parseInt(key, 10), held?.laidFrom ?? Infinity), span: around }
        ))
      })
    },
  })

  /** The scroller holds the bottom, so what comes in there would move the text up. */
  const drawLater = useCallback(() => {
    const scroller = scrollerRef.current!
    if (scroller.scrollTop <= -BOTTOM_PX) return
    const last = [...scroller.querySelectorAll('[data-block]')].at(-1)!
    const before = last.getBoundingClientRect().top
    flushSync(() => setSpan(({ from, to }) => ({ from, to: Math.max(0, to - SPAN_STEP) })))
    scroller.scrollTop += last.getBoundingClientRect().top - before
  }, [setSpan])
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined)
  // The kept place can be at the end in a list that is higher now, and no scroll event says so.
  useLayoutEffect(() => {
    const { scrollTop, clientHeight } = scrollerRef.current!
    if (kept?.frozen.span?.to === 0 && clientHeight > 0 && scrollTop > -BOTTOM_PX) setFrozen(null)
  }, [kept])
  useLayoutEffect(() => {
    if (kept?.frozen.span?.to) rest.current = setTimeout(drawLater, SCROLL_REST_MS)
    return () => clearTimeout(rest.current)
  }, [kept, drawLater])

  const onScroll = () => {
    clearTimeout(rest.current)
    if (nav.onScroll()) return
    const atBottom = scrollerRef.current!.scrollTop > -BOTTOM_PX
    if (atBottom && !showsEnd) {
      rest.current = setTimeout(drawLater, SCROLL_REST_MS)
      return
    }
    if (atBottom === !frozen) return
    setFrozen(atBottom ? null : { end: page.end, sent, preview, working })
  }

  const jumpToEnd = () => {
    flushSync(() => setFrozen(null))
    scrollerRef.current!.scrollTop = 0
    nav.reset()
  }
  useImperativeHandle(ref, () => ({ jumpToEnd }))

  const dismiss = (id: number) => {
    setFrozen(held => held && { ...held, sent: held.sent.filter(message => message.id !== id) })
    onDismiss(id)
  }

  const goNext = () => {
    const next = nav.findNext()
    if (next === undefined) jumpToEnd()
    else nav.jumpTo(next)
  }

  const isHeld = hasUndrawn && frozen !== null
  useEffect(() => {
    if (!hasOlder && !hasUndrawn) return
    const observer = new IntersectionObserver(
      (entries) => {
        const isNear = entries.at(-1)!.isIntersecting
        if (!hasUndrawn) onNearStart(isNear)
        else if (isNear) setSpan(({ from, to }) => ({ from: from + SPAN_STEP, to }))
      },
      { root: scrollerRef.current, rootMargin: OLDER_MARGIN },
    )
    observer.observe(olderRef.current!)
    return () => {
      observer.disconnect()
      onNearStart(false)
    }
  // `isHeld`: `setSpan` does nothing before, and WebKit can tell of the top before the scroll event.
  }, [hasOlder, hasUndrawn, span, isHeld, setSpan, onNearStart])

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
    <div inert={openAgent !== null} className="isolate flex-1 min-h-0 flex flex-col">
    {(prompts.length > 0 || hasOlder) && (
      <PromptBar
        prompts={prompts} current={nav.current} hasOlder={hasOlder} open={nav.listOpen} onOpenChange={nav.setListOpen} onChoose={key => nav.jumpTo(key, true)}
        onPrevious={nav.canGoPrevious ? nav.goPrevious : null} onNext={frozen ? goNext : null} waiting={nav.waiting} title={promptsTitle}
      />
    )}
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollerRef}
        role="region"
        aria-label="Conversation"
        data-testid="chat-scroller"
        className="chat-scroller h-full flex flex-col-reverse overflow-y-auto overflow-x-hidden"
        onScroll={onScroll}
        onClick={(e) => {
          holdDisclosure(e, scrollerRef.current!)
          runTextControl(e, scrollerRef.current!, onOpenFile)
        }}
      >
        <div className="chat-column flex flex-col gap-3 px-3 pt-3 mb-auto">
          {(hasOlder || hasUndrawn) && (
            <div ref={olderRef} className="text-center text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
              Loading earlier messages…
            </div>
          )}
          <Blocks
            handle={handle} log={log} rows={drawn} laidFrom={frozen?.laidFrom} asked={asked} questionId={`${page.logId} ${asked?.key}`} onAnswer={stillOpen ? onAnswer : null}
            disclosures={disclosures} running={running} pendingFrom={pendingFrom} place={place} renderIn={renderIn}
            subagents={subagents} peers={peers}
          />
          {/* As its record will be drawn, so that the change to it moves nothing. */}
          {showsEnd && tail.preview && (
            <div key={tail.preview.id} className="chat-block" data-copyable data-testid="chat-preview">
              <AssistantText text={tail.preview.text} render={renderIn(lastFolder(items))} />
            </div>
          )}
          {showsEnd && tail.sent.map((message, i) => !message.seen && (
            <SentBubble
              key={message.id} message={message} waits={busy && message.queued} onDismiss={dismiss} onEdit={i === tail.sent.length - 1 ? onEditWaiting : null}
              open={openRows.has(sentRow(message))} onToggle={setRows}
            />
          ))}
          {rows.length === 0 && tail.sent.length === 0 && !tail.preview && !hasOlder && (
            <p className="py-8 text-center text-ui-lg" style={{ color: 'var(--sol-text)' }}>No messages yet</p>
          )}
          {/* Always there, so that no message moves when the work starts or ends. */}
          <div role="status" data-testid="chat-working" className="chat-working flex items-center gap-1.5 text-ui-md">
            {!showsEnd ? 'Loading later messages…' : work && <WorkingLine {...work} />}
          </div>
        </div>
      </div>
      {frozen && (
        <button
          type="button"
          aria-label={tail.hasNew ? undefined : 'Newest messages'}
          onMouseDown={e => e.preventDefault()}
          onClick={jumpToEnd}
          className="chat-pill absolute left-1/2 -translate-x-1/2 bottom-3 inline-flex items-center justify-center gap-1 rounded-full text-ui-md font-medium cursor-pointer"
        >
          {tail.hasNew && 'New messages '}<ArrowDown size={tail.hasNew ? 12 : 16} aria-hidden="true" />
        </button>
      )}
    </div>
    </div>
    {openAgent !== null && (
      <SubagentView
        key={openAgent} handle={handle} id={openAgent} agents={agents} process={process}
        visible={visible} place={place} onOpenFile={onOpenFile} onClose={() => onOpenAgent(null)}
      />
    )}
    </div>
  )
}

interface BlocksProps extends Pick<MessageListProps, 'handle' | 'running' | 'place' | 'peers' | 'onAnswer'> {
  log: ChatLogRef | null
  rows: ChatRow[]
  laidFrom: number | undefined
  asked: ReturnType<typeof openQuestion>
  questionId: string
  disclosures: Disclosures
  subagents: SubagentRows
  pendingFrom: number
  renderIn: (folder?: string | null) => (text: string) => string
}

const Blocks = memo(function Blocks({ handle, log, rows, laidFrom, asked, questionId, onAnswer, disclosures, subagents, running, pendingFrom, place, peers, renderIn }: BlocksProps) {
  const askedItem = useMemo(() => asked && { ...asked, text: textAboveChoices(asked) }, [asked])
  const drawBlock = (block: ChatBlock, isLaid: boolean) => (
    <div
      key={block.key} className="chat-block" data-block={block.key}
      data-prompt={block.kind === 'message' && isUserPrompt(block.item) ? block.key : undefined}
      data-laid={isLaid || (laidFrom !== undefined && Number.parseInt(block.key, 10) >= laidFrom) || undefined}
      data-copyable={(block.kind === 'message' && block.item.kind === 'assistant' && !block.isOpenQuestion) || undefined}
      data-turn-end={(block.kind === 'message' && block.item.kind === 'turn_end') || undefined}
      data-open-question={(block.kind === 'message' && block.isOpenQuestion) || undefined}
    >
      {block.kind === 'tools'
        ? <ToolGroup steps={block.steps} log={log} running={running} disclosures={disclosures} pendingFrom={pendingFrom} place={place} renderIn={renderIn} />
        : block.kind === 'subagents'
        ? <SubagentGroup items={block.items} rows={subagents} />
        : (asked?.key !== block.key || asked.questions.length === 1)
          && <Message log={log} item={askedItem?.key === block.key ? askedItem : block.item} render={renderIn(block.item.folder)} peers={peers} open={disclosures.open.has(block.key)} onToggle={disclosures.set} />}
      {asked?.key === block.key && (
        <AsyncQuestion handle={handle} id={questionId} questions={asked.questions} onAnswer={onAnswer} />
      )}
    </div>
  )
  // An opened turn has its real height at once: it would get it later and move the text.
  return rows.map(row => row.kind !== 'fold' ? drawBlock(row, false) : (
    <Fragment key={row.key}>
      <div className="chat-block" data-block={row.key} data-laid><TurnFoldRow fold={row} disclosures={disclosures} /></div>
      {disclosures.open.has(row.id) && row.blocks.map(block => drawBlock(block, true))}
    </Fragment>
  ))
})

/** One renderer for each folder, stable: a new one parses each message again. */
function rendererByFolder(place: ChatPlace | undefined): (folder?: string | null) => (text: string) => string {
  const made = new Map<string | null, (text: string) => string>()
  return (folder = '.') => {
    const render = made.get(folder) ?? chatMarkdown(place, folder)
    made.set(folder, render)
    return render
  }
}

const Message = memo(function Message({ log, item, render, peers, open, onToggle }: {
  log: ChatLogRef | null
  item: MessageItem
  render: (text: string) => string
  peers?: ChatPeers
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}) {
  switch (item.kind) {
    case 'user':
      return <UserMessage log={log} item={item} open={open} onToggle={onToggle} />
    case 'agent':
      return <AgentText id={item.key} from={item.from} onOpenPeer={peers?.opens(item.from, item.ts) ? () => peers.open(item.from, item.ts) : undefined} text={item.text} open={open} onToggle={onToggle} />
    case 'assistant':
      return <AssistantText text={item.text} ts={item.ts} render={render} />
    case 'notice':
    case 'info':
      return <NoticeText id={item.key} kind={item.kind} text={item.text} isError={item.kind === 'notice' && item.isError} open={open} onToggle={onToggle} />
    case 'turn_end':
      return <div className="chat-notice chat-turn-end" data-chat-kind="turn_end">Worked for {formatDuration(item.durationMs)}{item.ts && ` · ${clockTime(item.ts)}`}</div>
    case 'recap':
      return <div className="chat-recap" data-chat-kind="recap"><span aria-hidden="true">※ </span><b>Recap</b> <i>{item.text}</i></div>
    case 'interrupted':
      return <div className="chat-notice" data-chat-kind="interrupted">Interrupted</div>
  }
})

function UserMessage({ log, item: { key, ts, text, images = 0 }, open, onToggle }: {
  log: ChatLogRef | null
  item: MessageItem & { kind: 'user' }
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}) {
  if (images === 0 || log === null) return <UserText id={key} text={text} ts={ts} open={open} onToggle={onToggle} />
  const words = withoutLastMarks(text)
  // As `SentBubble`, so that the change to the record moves nothing.
  return (
    <div className="flex flex-col items-end gap-1">
      <ImageStrip urls={Array.from({ length: images }, (_, i) => chatImageUrl(log, key, i))} />
      {words && <UserText id={key} text={words} ts={ts} open={open} onToggle={onToggle} />}
    </div>
  )
}

function AssistantText({ text, ts, render }: { text: string; ts?: string | null; render: (text: string) => string }) {
  return (
    <>
      <MarkdownText text={text} render={render} kind="assistant" />
      {ts && <time className="chat-time" dateTime={ts} title={fullTime(ts)}>{shortTime(ts)}</time>}
      <button type="button" tabIndex={-1} className="chat-copy" aria-label="Copy message" onClick={() => void copy(text)}>
        <Copy size={12} aria-hidden="true" />
      </button>
    </>
  )
}

const sentRow = (message: SentMessage): string => `sent ${message.id}`

function SentBubble({ message, waits, onDismiss, onEdit, open, onToggle }: {
  message: SentMessage; waits: boolean; onDismiss: (id: number) => void; onEdit: (() => void) | null
  open: boolean; onToggle: (ids: string[], open: boolean) => void
}) {
  const unconfirmed = message.state === 'unconfirmed'
  const hint = message.state === 'pending' && waits && 'Queued'
  return (
    <div className="flex flex-col items-end gap-1" data-testid="chat-sent" data-state={message.state}>
      <ImageStrip urls={(message.images ?? []).map(uploadUrl)} />
      {message.text.trim() && <UserText id={sentRow(message)} text={message.text} open={open} onToggle={onToggle} dimmed />}
      {unconfirmed && (
        <div className="flex items-center gap-1 text-ui-sm" style={{ color: 'var(--sol-text)' }}>
          {isCommand(message) ? 'Sent. See Terminal for the result.' : 'Not confirmed. Check Terminal.'}
          <button type="button" aria-label="Dismiss message" className="p-1 cursor-pointer" onClick={() => onDismiss(message.id)}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
      {hint && (
        <div className="text-ui-sm" style={{ color: 'var(--sol-text)' }}>
          <span>{hint}</span>
          {onEdit && <> · <button type="button" title="Back into the draft, with all that waits" className="chat-edit-waiting cursor-pointer" onClick={onEdit}>Edit</button></>}
        </div>
      )}
    </div>
  )
}
