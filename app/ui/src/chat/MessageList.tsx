// The scrolling transcript. The scroller is a reversed column, so the browser
// itself holds the bottom: new items need no scroll, and an older page added at the
// top moves nothing. No scroll or touch handler writes `scrollTop` — that would end
// the momentum of a touch scroll on iOS. Only a tap or a send does.
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, Copy, X } from 'lucide-react'
import { toast } from 'sonner'
import { writeTextToClipboard } from '../lib/clipboard'
import { AgentText } from './AgentText'
import { AsyncQuestion } from './AsyncQuestion'
import { chatMarkdown } from './chatMarkdown'
import { formatDuration } from './duration'
import type { ChatPlace, FileRef } from './filePaths'
import { ImageStrip } from './ImageStrip'
import type { LiveText } from './live'
import { MarkdownText } from './MarkdownText'
import { NoticeText } from './NoticeText'
import { PromptBar } from './PromptBar'
import { isUserPrompt } from './promptNav'
import { SubagentGroup, type SubagentRows } from './SubagentGroup'
import { findSubagent, foldSubagents } from './subagents'
import { SubagentView } from './SubagentView'
import { ToolGroup, type Disclosures } from './ToolGroup'
import { isCommand, lastFolder, liveItems, openQuestion, openTurnStart, textAboveChoices, toBlocks, visibleItems, visibleTail, type ChatBlock, type FrozenTail, type MessageItem, type SentMessage, type Transcript } from './transcript'
import { usePromptNav } from './usePromptNav'
import { useReadingPlace } from './useReadingPlace'
import { UserText } from './UserText'
import { WorkingLine, type Work } from './WorkingLine'

/** Within this distance the user is at the bottom and follows the tail. */
const BOTTOM_PX = 32
/** How far above the viewport the older pages start to load. */
const OLDER_MARGIN = '800px 0px 0px 0px'

export interface MessageListHandle {
  /** For a tap of the user: go to the live end. */
  jumpToEnd: () => void
}

export interface MessageListProps {
  ref?: Ref<MessageListHandle>
  handle: string
  /** Under what the place where the user reads is kept. */
  placeKey?: string
  page: Transcript
  sent: SentMessage[]
  /** The reply that is written now and is not in `page`. */
  preview: LiveText | null
  /** The agent is at work, so a queued message still waits. */
  busy: boolean
  /** The last turn has not ended: a call with no result can still get one. */
  turnOpen: boolean
  /** Null when the agent is not at work. */
  work: Work | null
  /** The ids of the calls that run now. */
  running: ReadonlySet<string>
  /** When the process of the agent began. */
  process?: string
  /** False while the pane is a hidden tab. */
  visible: boolean
  /** The subagent whose transcript covers the list; null for none. */
  openAgent: string | null
  onOpenAgent: (id: string | null) => void
  /** Where the files of the session are. Absent when they cannot open: a path is then
   *  text. Must be stable. */
  place?: ChatPlace
  onOpenFile: (file: FileRef) => void
  /** The start of what is loaded is near: older pages are wanted while this holds. */
  onNearStart: (near: boolean) => void
  /** The user looks for a prompt that is not loaded: much of the log is wanted. */
  onWantAll: (want: boolean) => void
  onDismiss: (id: number) => void
  /** Sends the answer to a question. Null while no message can go out. */
  onAnswer: ((text: string) => void) | null
}

/** Key it by the epoch of the transcript: scroll, freeze and open rows are those of
 *  one content. */
export function MessageList({ ref, handle, placeKey = handle, page, sent, preview, busy, turnOpen, work, running, process, visible, openAgent, onOpenAgent, place, onOpenFile, onNearStart, onWantAll, onDismiss, onAnswer }: MessageListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const olderRef = useRef<HTMLDivElement>(null)
  const { place: kept, leaveAt } = useReadingPlace(placeKey, page.epoch, scrollerRef)
  const [frozen, setFrozen] = useState<FrozenTail | null>(kept?.frozen ?? null)
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(kept?.openRows ?? new Set())
  useEffect(() => leaveAt(frozen, openRows), [leaveAt, frozen, openRows])
  // The kept place can be at the end in a list that is higher now, and no scroll event says so.
  useLayoutEffect(() => {
    if (kept && scrollerRef.current!.scrollTop > -BOTTOM_PX) setFrozen(null)
  }, [kept])
  const items = useMemo(() => visibleItems(page.items, frozen?.end), [page.items, frozen?.end])
  const tail = useMemo(() => visibleTail(page, sent, preview, frozen), [page, sent, preview, frozen])
  const blocks = useMemo(() => toBlocks(items), [items])
  // It stays in what the user reads, but an answer that is not shown yet closes it.
  const asked = useMemo(() => openQuestion(items), [items])
  const stillOpen = useMemo(() => asked !== null && openQuestion(page.items)?.key === asked.key, [asked, page.items])
  const hasOlder = page.start > 0
  const renderIn = useMemo(() => rendererByFolder(place), [place])
  const pendingFrom = turnOpen ? openTurnStart(page.items) : Infinity

  // From all that is loaded: a row changes also while the user reads above.
  const agents = useMemo(() => foldSubagents(page.items, { process, running, pendingFrom }), [page.items, process, running, pendingFrom])
  const subagents: SubagentRows = useMemo(
    () => ({ handle, agents, active: visible && openAgent === null, onOpen: onOpenAgent }), [handle, agents, visible, openAgent, onOpenAgent],
  )

  const setRows = useCallback((ids: string[], open: boolean) => setOpenRows((rows) => {
    const next = new Set(rows)
    for (const id of ids) {
      if (open) next.add(id)
      else next.delete(id)
    }
    return next
  }), [])
  const disclosures: Disclosures = useMemo(() => ({ open: openRows, set: setRows }), [openRows, setRows])

  const prompts = useMemo(() => liveItems(page.items).filter(isUserPrompt), [page.items])
  const nav = usePromptNav({
    scrollerRef, drawn: tail, hasOlder, onWantAll,
    freezeAt: key => flushSync(() => setFrozen(held => (
      { end: page.end, sent, preview, laidFrom: Math.min(Number.parseInt(key, 10), held?.laidFrom ?? Infinity) }
    ))),
  })

  const onScroll = () => {
    if (nav.onScroll()) return // A jump to the last screen stays frozen at the bottom.
    const atBottom = scrollerRef.current!.scrollTop > -BOTTOM_PX
    if (atBottom === !frozen) return
    setFrozen(atBottom ? null : { end: page.end, sent, preview })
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
    <div className="relative flex-1 min-h-0 flex flex-col">
    {/* It keeps its size and its place below the transcript of a subagent. */}
    <div inert={openAgent !== null} className="isolate flex-1 min-h-0 flex flex-col">
    {(prompts.length > 0 || hasOlder) && (
      <PromptBar
        prompts={prompts} current={nav.current} hasOlder={hasOlder} open={nav.listOpen} onOpenChange={nav.setListOpen} onChoose={nav.jumpTo}
        onPrevious={nav.canGoPrevious ? nav.goPrevious : null} onNext={frozen ? goNext : null} waiting={nav.waiting}
      />
    )}
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollerRef}
        data-testid="chat-scroller"
        className="chat-scroller h-full flex flex-col-reverse overflow-y-auto overflow-x-hidden"
        onScroll={onScroll}
        onClick={(e) => {
          holdDisclosure(e, scrollerRef.current!)
          runTextControl(e, onOpenFile)
        }}
      >
        <div className="chat-column flex flex-col gap-3 px-3 pt-3 mb-auto">
          {hasOlder && (
            <div ref={olderRef} className="text-center text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
              Loading earlier messages…
            </div>
          )}
          <Blocks
            handle={handle} blocks={blocks} laidFrom={frozen?.laidFrom} asked={asked} questionId={`${page.logId} ${asked?.key}`} onAnswer={stillOpen ? onAnswer : null}
            disclosures={disclosures} running={running} pendingFrom={pendingFrom} place={place} renderIn={renderIn}
            subagents={subagents}
          />
          {/* As its record will be drawn, so that the change to it moves nothing. */}
          {tail.preview && (
            <div key={tail.preview.id} className="chat-block" data-copyable data-testid="chat-preview">
              <AssistantText text={tail.preview.text} render={renderIn(lastFolder(items))} />
            </div>
          )}
          {tail.sent.map(message => !message.seen && (
            <SentBubble
              key={message.id} message={message} waits={busy && message.queued} onDismiss={dismiss}
              open={openRows.has(sentRow(message))} onToggle={setRows}
            />
          ))}
          {blocks.length === 0 && tail.sent.length === 0 && !tail.preview && !hasOlder && (
            <p className="py-8 text-center text-ui-lg" style={{ color: 'var(--sol-text)' }}>No messages yet</p>
          )}
          {/* Always there, so that no message moves when the work starts or ends. */}
          <div role="status" data-testid="chat-working" className="chat-working flex items-center gap-1.5 text-ui-md">
            {work && <WorkingLine {...work} />}
          </div>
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
    </div>
    {openAgent !== null && (
      <SubagentView
        key={openAgent} handle={handle} id={openAgent} agent={findSubagent(agents, openAgent)} process={process}
        visible={visible} place={place} onOpenFile={onOpenFile} onClose={() => onOpenAgent(null)}
      />
    )}
    </div>
  )
}

interface BlocksProps extends Pick<MessageListProps, 'handle' | 'running' | 'place' | 'onAnswer'> {
  blocks: ChatBlock[]
  /** Of the frozen tail. */
  laidFrom: number | undefined
  /** The question whose choices are shown. */
  asked: ReturnType<typeof openQuestion>
  questionId: string
  disclosures: Disclosures
  subagents: SubagentRows
  pendingFrom: number
  renderIn: (folder?: string | null) => (text: string) => string
}

/** All that the log has. Typed text and a reply that is written now do not draw it again. */
const Blocks = memo(function Blocks({ handle, blocks, laidFrom, asked, questionId, onAnswer, disclosures, subagents, running, pendingFrom, place, renderIn }: BlocksProps) {
  const askedItem = useMemo(() => asked && { ...asked, text: textAboveChoices(asked) }, [asked])
  return blocks.map(block => (
    <div
      key={block.key} className="chat-block" data-block={block.key}
      data-prompt={block.kind === 'message' && isUserPrompt(block.item) ? block.key : undefined}
      data-laid={(laidFrom !== undefined && Number.parseInt(block.key, 10) >= laidFrom) || undefined}
      data-copyable={(block.kind === 'message' && block.item.kind === 'assistant') || undefined}
    >
      {block.kind === 'tools'
        ? <ToolGroup steps={block.steps} running={running} disclosures={disclosures} pendingFrom={pendingFrom} place={place} renderIn={renderIn} />
        : block.kind === 'subagents'
        ? <SubagentGroup items={block.items} rows={subagents} />
        // A form for several questions has all of the text.
        : (asked?.key !== block.key || asked.questions.length === 1)
          && <Message item={askedItem?.key === block.key ? askedItem : block.item} render={renderIn(block.item.folder)} open={disclosures.open.has(block.key)} onToggle={disclosures.set} />}
      {asked?.key === block.key && (
        <AsyncQuestion handle={handle} id={questionId} questions={asked.questions} onAnswer={onAnswer} />
      )}
    </div>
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

async function copy(text: string): Promise<void> {
  if (await writeTextToClipboard(text)) toast.success('Copied')
  else toast.error('Copy failed')
}

/** A tap on a control in the text: that is HTML of `chatMarkdown`, with no handlers. */
function runTextControl(e: MouseEvent, onOpenFile: (file: FileRef) => void): void {
  const control = (e.target as Element).closest<HTMLElement>('[data-copy], [data-path]')
  if (!control) return
  e.preventDefault()
  const { path, folder, line } = control.dataset
  if (path === undefined) void copy(control.parentElement!.querySelector('code')!.textContent)
  else onOpenFile({ name: path, folder, ...(line !== undefined && { line: Number(line) }) })
}

/** A disclosure opens downward, but the scroller holds the bottom, so everything from
 *  its top up would jump by the height of what it opened. Hold the top. */
function holdDisclosure(e: MouseEvent, scroller: HTMLElement): void {
  const row = (e.target as Element).closest('[data-disclosure] > [aria-expanded]')?.parentElement
  if (!row) return
  const before = row.getBoundingClientRect().top
  // The click handler of the row has run; draw its result now, to measure it.
  flushSync(() => {})
  scroller.scrollTop += row.getBoundingClientRect().top - before
}

const Message = memo(function Message({ item, render, open, onToggle }: {
  item: MessageItem
  render: (text: string) => string
  /** The whole text of a long user message or notice is shown. */
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
}) {
  switch (item.kind) {
    case 'user':
      return <UserText id={item.key} text={item.text} open={open} onToggle={onToggle} />
    case 'agent':
      return <AgentText id={item.key} from={item.from} text={item.text} open={open} onToggle={onToggle} />
    case 'assistant':
      return <AssistantText text={item.text} render={render} />
    case 'notice':
    case 'info':
      return <NoticeText id={item.key} kind={item.kind} text={item.text} open={open} onToggle={onToggle} />
    case 'turn_end':
      return <div className="chat-notice" data-chat-kind="turn_end">Worked for {formatDuration(item.durationMs)}{item.ts && ` · ${clockTime(item.ts)}`}</div>
    case 'recap':
      return <div className="chat-recap" data-chat-kind="recap"><span aria-hidden="true">※ </span><b>Recap</b> <i>{item.text}</i></div>
    case 'interrupted':
      return <div className="chat-notice" data-chat-kind="interrupted">Interrupted</div>
  }
})

const clockTime = (ts: string): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

function AssistantText({ text, render }: { text: string; render: (text: string) => string }) {
  return (
    <>
      <MarkdownText text={text} render={render} kind="assistant" />
      <button type="button" className="chat-copy" aria-label="Copy message" onClick={() => void copy(text)}>
        <Copy size={12} aria-hidden="true" />
      </button>
    </>
  )
}

const sentRow = (message: SentMessage): string => `sent ${message.id}`

function SentBubble({ message, waits, onDismiss, open, onToggle }: {
  message: SentMessage; waits: boolean; onDismiss: (id: number) => void
  open: boolean; onToggle: (ids: string[], open: boolean) => void
}) {
  const unconfirmed = message.state === 'unconfirmed'
  const hint = [
    message.state === 'pending' && waits && 'Queued',
    !unconfirmed && isCommand(message) && 'Menus open in Terminal',
  ].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col items-end gap-1" data-testid="chat-sent" data-state={message.state}>
      <ImageStrip images={message.images ?? []} />
      {message.text.trim() && <UserText id={sentRow(message)} text={message.text} open={open} onToggle={onToggle} dimmed />}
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
