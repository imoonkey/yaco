import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { ApiError, errorText } from '../lib/apiError'
import { interruptSession, sendToSession, takeBack } from '../hooks/useApi'
import { NoAnswerError, SESSION_LIMIT_MS } from '../lib/write'
import type { AgentSession, SessionStatus } from '../types'
import { ContinueButton } from '../components/ContinueButton'
import { giveBack } from './addToDraft'
import { Composer } from './Composer'
import { ownCommand, type OwnCommand } from './ownCommands'
import { StatusBar } from './StatusBar'
import { isTypingEarly, onTypingGiven, takeTyping } from '../lib/earlyTyping'
import { dictate, focusComposer, prependToDraft } from './dictation'
import { useFileDrop } from './images'
import { openTurn, runningTools } from './live'
import { MessageList, type MessageListHandle } from './MessageList'
import { holdPage } from './pageCache'
import { previewOf } from './preview'
import { PromptCard, UnsureAnswer } from './PromptCard'
import { chatOwner, getChatSession, updateChatSession, useChatSession, type ChatOwner, type ChatSession } from './sessionStore'
import { hasFailed, isAnswered, isCommand, isCommandText, isCovered, isPrompt, lastEvent, openQuestion, unsettled, type ChatItem, type SentMessage, type Transcript } from './transcript'
import { placeIn, storedPlace, storePlace } from './storedPlace'
import { TerminalNote } from './TerminalNote'
import { readNewest, useChatTranscript, useDocumentVisible } from './useChatTranscript'
import { QuoteButton } from './QuoteButton'
import { useFirstLooks, useMenu } from './useMenu'
import { useMode } from './useMode'
import { useSuggestion } from './useSuggestion'
import { useTypingAnywhere } from './useTypingAnywhere'
import type { ChatFiles } from './useChatFiles'
import type { ChatPeers } from './useChatPeers'
import type { ChatVoice } from './VoiceTake'

const CONFIRM_MS = 15_000
const STOP_LOCK_MS = 3000
/** For the older pages that have the place where the user read before a reload. */
const RETURN_MS = 2000
const NO_ITEMS: ChatItem[] = []

/** A `blocked` session must not get any text: a send ends with Enter, and in a permission dialog
 * Enter approves the request. */
const ACCEPTS_TEXT = new Set<SessionStatus>(['starting', 'processing', 'idle'])

/** Unique over reloads too, because sent messages outlive them. */
let nextId = Date.now()


export interface ChatViewProps {
  session: AgentSession
  isMobile: boolean
  visible: boolean
  focused: boolean
  passive?: boolean
  /** The list has it no more. Its text stays, and nothing is asked of the server. */
  ended?: boolean
  voice: ChatVoice
  files: ChatFiles
  /** False when it failed: the text comes back. */
  onCommand: (command: OwnCommand) => Promise<boolean>
  peers?: ChatPeers
  /** For a session that crashed or is at its usage limit. */
  onContinue?: () => Promise<void>
}

export function ChatView({ session, isMobile, visible, focused, passive, ended = false, voice, files, peers, onContinue, onCommand }: ChatViewProps) {
  const { name } = session
  const status = ended ? 'idle' : session.status
  const { draft, images, uploading, imageError, imagesUnsaved, sent, page: lastRead, stoppedAt, stopping, held, menu, unsureAnswer, endRequests } = useChatSession(name)
  const [error, setError] = useState<string | null>(null)
  /** What the terminal refused. It goes away with the menu that was the reason, and that of a Stop
   * with the work. */
  const [refusal, setRefusal] = useState<{ text: string; byMenu: boolean; ofStop: boolean } | null>(null)
  if (refusal?.ofStop && status === 'idle') setRefusal(null)
  const lookForMenu = useMenu(name, menu, visible && !ended)
  const refuse = async (text: string, short: string, ofStop = false) => {
    setRefusal({ text, byMenu: false, ofStop })
    await lookForMenu()
    if (getChatSession(name).menu !== null) setRefusal(now => now && { ...now, text: short, byMenu: true })
  }
  const refused = refusal && (menu !== null || !refusal.byMenu) ? refusal.text : null
  const [nearStart, setNearStart] = useState(false)
  const [wantAll, setWantAll] = useState(false)
  const [opened, setOpened] = useState<{ epoch: number; id: string } | null>(null)
  const [stored] = useState(() => (getChatSession(name).place ? null : storedPlace(name)))
  const lost = useRef(stored)
  const [returning, setReturning] = useState(stored !== null)
  const readsBack = returning && lastRead !== null
  const isSeen = useDocumentVisible() && visible
  const stopReturning = useCallback(() => {
    if (lost.current) storePlace(name, null, null)
    lost.current = null
    setReturning(false)
  }, [name])
  const settle = useCallback((page: Transcript) => {
    const found = lost.current && placeIn(page, lost.current)
    if (found !== 'wait') stopReturning()
    updateChatSession(name, s => ({
      ...(found !== null && found !== 'wait' && { place: found }),
      sent: unsettled(s.sent, page), page, held: s.held && isAnswered(page, s.held) ? null : s.held,
    }))
  }, [name, stopReturning])
  useEffect(() => holdPage(name), [name])
  const { page, live, current, failed } = useChatTranscript(name, {
    cached: lastRead,
    visible: visible && !ended,
    busy: status === 'processing' || sent.some(m => m.state !== 'unconfirmed'),
    // What settles a message or the note after a Stop can be logged while the page is
    // away, further back than the newest page.
    wantOlder: nearStart || readsBack || (lastRead !== null
      && (sent.some(m => !isCovered(m, lastRead)) || (held !== null && lastRead.start > held.end))),
    wantAll: wantAll || readsBack,
    isDrawn: !returning,
    onRead: settle,
  })
  useEffect(() => {
    if (!readsBack || !isSeen) return // Nothing is read then.
    const timer = setTimeout(stopReturning, RETURN_MS)
    return () => clearTimeout(timer)
  }, [readsBack, isSeen, stopReturning])

  useFirstLooks(visible && !ended && status === 'idle' && page?.items.length === 0 && sent.length === 0, lookForMenu)

  const epoch = page?.epoch ?? 0
  const openAgent = opened?.epoch === epoch ? opened.id : null
  const setOpenAgent = useCallback((id: string | null) => setOpened(id === null ? null : { epoch, id }), [epoch])

  const lastItem = page ? lastEvent(page) : undefined
  // The prompt came back unanswered: Claude logs no interrupt, and stays `processing`.
  const returned = held?.status === (session.statusEnteredAt ?? '') && isPrompt(lastItem)
  // After an Escape in the terminal the status is `processing` until the next reconcile. A message
  // sent since then is new work, also when the log does not show it, as a `/compact`.
  const stopped = (lastItem?.kind === 'interrupted' || returned || (page !== null && hasFailed(page))) && !sent.some(m => m.state === 'pending')
  const working = page !== null && status === 'processing' && !stopped
  // Not with `working`: that can end before the read that brings the record.
  const preview = useMemo(() => (stopped ? null : previewOf(openTurn(live, page), page)), [stopped, live, page])
  const turn = useMemo(() => (working ? openTurn(live, page) : null), [working, live, page])
  const tools = useMemo(() => runningTools(turn, page), [turn, page])
  const running = useMemo(() => new Set(tools.map(tool => tool.id)), [tools])

  // One at a time: two sends would type into one input box, and the Escape of a Stop could fall
  // between a paste and its Enter. Both note the end of the log, so they wait until the page is
  // current.
  const sending = status === 'starting' || sent.some(m => m.state === 'sending')

  // A layout effect: the composer looks for the focus after it.
  const isLoaded = page !== null
  const [composed, setComposed] = useState(0)
  useEffect(() => onTypingGiven(name, () => setComposed(n => n + 1)), [name])
  useLayoutEffect(() => {
    const hadFocus = isTypingEarly()
    if (!isLoaded || (hadFocus && !visible)) return
    const typed = takeTyping(name, () => setComposed(n => n + 1))
    if (typed) dictate(name, typed.text.replace(/\n+$/, ''))
    if (hadFocus && !isTypingEarly()) focusComposer(name)
  }, [name, isLoaded, visible, composed])

  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<MessageListHandle>(null)
  const seenEndRequests = useRef(endRequests)
  useEffect(() => {
    if (seenEndRequests.current === endRequests) return
    seenEndRequests.current = endRequests
    stopReturning()
    // After the effect: the jump draws the list at once.
    queueMicrotask(() => listRef.current?.jumpToEnd())
  }, [endRequests, stopReturning])
  /** `first`: the message waits for it, as one that is on its way, and comes back when it fails. */
  const send = async (answer?: string, first?: () => Promise<boolean>) => {
    if (!page || sending || stopping) return
    const [text, files] = answer === undefined ? [draft, images] : [answer, []]
    const id = nextId++
    const owner = chatOwner(name)
    setError(null)
    setRefusal(null)
    const heldBefore = getChatSession(name).held
    const startedAt = Date.now()
    updateChatSession(name, s => ({
      held: null, unsureAnswer: null, ...(answer === undefined && { draft: '', images: [], imageError: null }), sent: [...s.sent, { id, text, images: files, state: 'sending', queued: working, ...(first && { waits: true as const }), logId: page.logId, after: page.end }],
    }))
    if (answer === undefined) {
      stopReturning()
      listRef.current?.jumpToEnd()
    }
    updateChatSession(name, () => ({ news: null }))
    const answered = (s: ChatSession, page = s.page) => {
      const open = s.sent.flatMap(m => (m.id !== id ? m : m.seen ? [] : { ...m, state: 'pending' as const }))
      return page ? unsettled(open, page) : open
    }
    try {
      const isDenied = !first || await first()
      if (!isDenied || Date.now() - startedAt > SESSION_LIMIT_MS) {
        if (isDenied) setError('Not sent: The connection was lost.') // Nothing goes out later by itself.
        updateChatSession(owner.name, s => ({ held: heldBefore, sent: s.sent.filter(m => m.id !== id), draft: giveBack(text, s.draft), images: [...files, ...s.images] }))
        return
      }
      if (first) {
        updateChatSession(owner.name, s => ({
          sent: s.sent.map(({ waits: _, ...m }) => (m.id === id && s.page ? { ...m, logId: s.page.logId, after: s.page.end } : m)),
        }))
      }
      await sendToSession(owner.name, text, files)
      updateChatSession(owner.name, s => ({ sent: answered(s) }))
      if (isCommandText(text) && files.length === 0) await lookForMenu()
    } catch (e) {
      // A request can fail after its text arrived, but a refusal comes before it. A new
      // log says nothing about it.
      const refused = e instanceof ApiError && e.status < 500
      const newest = refused ? null : await readNewest(owner.name)
      const now = getChatSession(owner.name)
      const logId = now.sent.find(m => m.id === id)?.logId ?? null
      const sameLog = logId === null || logId === newest?.logId
      const open = refused || !sameLog ? now.sent : answered(now, newest)
      const delivered = !open.some(m => m.id === id)
      const unsure = answer !== undefined && !refused && sameLog
      updateChatSession(owner.name, s => ({
        sent: open.flatMap(m => (m.id !== id ? m : unsure ? { ...m, state: 'unconfirmed' as const } : [])),
        ...(refused && { held: heldBefore }),
        ...(!delivered && answer === undefined && { draft: giveBack(text, s.draft), images: [...files, ...s.images] }),
      }))
      if (delivered || unsure) return
      const reason = `${refused ? 'Not sent' : 'Not confirmed'}: ${errorText(e)}`
      if (e instanceof ApiError && e.status === 409) await refuse(reason, 'Your message was not sent.')
      else setError(reason)
    }
  }
  const submit = async () => {
    const own = images.length + uploading === 0 ? ownCommand(draft) : null
    if (own === null) return send()
    updateChatSession(name, () => ({ draft: '' }))
    if (!await onCommand(own)) updateChatSession(name, s => ({ draft: giveBack(draft, s.draft) }))
  }
  const disabled = ended || !page || !ACCEPTS_TEXT.has(status)
  const isBusy = !current || sending || stopping
  /** The draft at an Enter during a Stop. It goes out after it, if it is still the draft. */
  const early = useRef<{ draft: string; images: typeof images; at: number } | null>(null)
  useEffect(() => {
    if (stopping) return
    const wanted = early.current
    early.current = null
    if (wanted?.draft !== draft || wanted.images !== images || uploading > 0 || held !== null || isBusy || disabled) return
    if (Date.now() - wanted.at > SESSION_LIMIT_MS) setError('Not sent: The connection was lost.') // Nothing goes out later by itself.
    else void submit()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the end of the wait sends
  }, [stopping])
  const latestSend = useRef(send)
  useEffect(() => { latestSend.current = send })
  const answer = useCallback((text: string) => void latestSend.current(text), [])
  const dismiss = useCallback((id: number, toDraft: boolean) => {
    const message = getChatSession(name).sent.find(m => m.id === id)
    if (!message) return
    updateChatSession(name, s => ({
      sent: s.sent.filter(m => m.id !== id),
      ...(toDraft && { draft: giveBack(message.text, s.draft), images: [...message.images ?? [], ...s.images] }),
    }))
    if (toDraft) focusComposer(name)
  }, [name])

  /** The prompt of a turn that was stopped before its first output is a draft again. It stays in the
   * box when that holds something else, or a picture, which only the terminal has. */
  const returnPrompt = async (owner: ChatOwner): Promise<'draft' | 'box' | 'unsure'> => {
    const { sent, page } = getChatSession(owner.name)
    const own = sent.filter(m => m.state === 'pending')
    const last = page ? lastEvent(page) : undefined
    const prompt = own.length > 0 ? own[0]! : last?.kind === 'user' ? last : undefined
    if (own.length > 1 || !prompt || (Array.isArray(prompt.images) ? prompt.images.length > 0 : prompt.images)) return 'box'
    try {
      await takeBack(owner.name, prompt.text, false)
    } catch (e) {
      console.warn('[chat] cannot take the prompt back:', e)
      if (e instanceof ApiError && e.status < 500) return 'box'
      // `returns`: its record in the log does not say where it is now.
      const lost: SentMessage = { id: own[0]?.id ?? nextId++, text: prompt.text, state: 'unconfirmed', queued: false, returns: true, logId: page?.logId ?? null, after: page?.end ?? 0 }
      updateChatSession(owner.name, s => ({ sent: [...s.sent.filter(m => m.id !== lost.id), lost] }))
      return 'unsure'
    }
    updateChatSession(owner.name, s => ({ sent: s.sent.filter(m => m !== prompt), held: null, draft: giveBack(prompt.text, s.draft) }))
    return 'draft'
  }

  const waitingTexts = session.provider === 'claude' && working ? sent.filter(m => m.state === 'pending' && m.queued) : []
  /** All at once: the terminal has one key for all that waits. */
  const editWaiting = async () => {
    setError(null)
    const owner = chatOwner(name)
    const text = waitingTexts.map(m => m.text).join('\n')
    const isTaken = (m: SentMessage) => waitingTexts.some(({ id }) => id === m.id)
    updateChatSession(name, s => ({ stopping: true, sent: s.sent.map(m => (isTaken(m) ? { ...m, returns: true } : m)) }))
    try {
      await takeBack(name, text, true)
      prependToDraft(owner.name, text)
      updateChatSession(owner.name, s => ({ sent: s.sent.filter(m => !isTaken(m)) }))
    } catch (e) {
      const refused = e instanceof ApiError && e.status < 500
      // Without an answer nobody knows if it still waits: in the draft too, it could go out twice.
      updateChatSession(owner.name, s => {
        const sent = s.sent.map(m => (!isTaken(m) ? m : refused ? { ...m, returns: undefined } : { ...m, state: 'unconfirmed' as const }))
        return { sent: s.page ? unsettled(sent, s.page) : sent }
      })
      setError(`${refused ? 'Cannot edit it' : 'Not confirmed'}: ${errorText(e)}`)
      early.current = null
    } finally {
      updateChatSession(owner.name, () => ({ stopping: false }))
    }
  }
  const canEditWaiting = waitingTexts.length > 0 && !stopping && !sending && uploading === 0 && voice.session === null && waitingTexts.every(m => !m.images?.length && !isCommand(m))

  // One Escape for each state of the session: a second one opens the rewind dialog
  // of Claude.
  const stateKey = `${session.statusEnteredAt} ${lastItem?.key}`
  const stop = async () => {
    setError(null)
    setRefusal(null)
    const owner = chatOwner(name)
    updateChatSession(name, () => ({ stoppedAt: stateKey, stopping: true }))
    setTimeout(() => updateChatSession(owner.name, s => ({
      stoppedAt: s.stoppedAt === stateKey ? null : s.stoppedAt,
    })), STOP_LOCK_MS)
    const startedAt = Date.now()
    try {
      const { inputHeld } = await interruptSession(name)
      const canReturn = session.provider === 'claude' && Date.now() - startedAt <= SESSION_LIMIT_MS
      const place = !inputHeld ? 'draft' : canReturn ? await returnPrompt(owner) : 'box'
      if (place === 'draft') return
      // What waited can be in that box now. If not, the log settles it.
      const left = { status: session.statusEnteredAt ?? '', logId: page?.logId ?? null, end: page?.end ?? 0, ...(place === 'unsure' && { unsure: true as const }) }
      updateChatSession(owner.name, s => ({
        held: s.page && isAnswered(s.page, left) ? null : left,
        sent: s.sent.map(m => (m.state === 'pending' ? { ...m, state: 'unconfirmed' } : m)),
      }))
    } catch (e) {
      const reason = `${e instanceof NoAnswerError ? 'Not confirmed' : 'Could not stop'}: ${errorText(e)}`
      if (e instanceof ApiError && e.status === 409) await refuse(reason, 'The agent was not stopped.', true)
      else setError(reason)
      early.current = null
    } finally {
      updateChatSession(owner.name, () => ({ stopping: false }))
    }
  }

  const suggested = useSuggestion(name, visible && !ended && status === 'idle' && session.idleReason !== 'limit' ? session.statusEnteredAt ?? '' : null)
  const suggestion = draft === '' && images.length + uploading === 0 && sent.length === 0 && !failed && voice.session === null ? suggested : null
  const takeSuggestion = suggestion === null ? null : () => dictate(name, suggestion)

  const mode = useMode(name, page?.context.mode, session.statusEnteredAt ?? '', visible && !ended && page !== null)
  const drop = useFileDrop(name, !disabled && openAgent === null)
  const alert = error ?? imageError
  const hasQuestion = useMemo(() => page !== null && openQuestion(page.items) !== null, [page])
  useTypingAnywhere(rootRef, name, visible && focused && !isMobile && !disabled && openAgent === null, hasQuestion)

  return (
    <div ref={rootRef} {...drop} data-terminal-surface data-testid="chat-view" className="chat-view relative h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
      {page && !returning
        ? (
          <MessageList
            ref={listRef} key={page.epoch} handle={name} page={page} sent={sent} preview={preview} busy={status === 'processing'} turnOpen={working || status === 'blocked'} stopsAtAnswer={isMobile} findable={visible && focused && !isMobile && openAgent === null}
            work={working ? { turnStart: turn?.startedAt ?? null, statusStart: current ? session.statusEnteredAt : undefined, tools, compacting: page.context.compacting } : null}
            running={running} process={page.context.process} visible={visible} openAgent={openAgent} onOpenAgent={setOpenAgent} place={files.place} onOpenFile={files.open} peers={peers} onNearStart={setNearStart} onWantAll={setWantAll} onDismiss={dismiss} onEditWaiting={canEditWaiting ? () => void editWaiting() : null}
            onAnswer={disabled || sending || failed || !current || stopping || sent.length > 0 ? null : answer}
          />
        )
        : (
          <div className="chat-late flex-1 flex items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            {failed ? 'Cannot load the chat. Trying again…' : 'Loading chat…'}
          </div>
        )}
      {page && openAgent === null && !ended && status !== 'crashed' && <QuoteButton handle={name} rootRef={rootRef} />}
      {status === 'idle' && !stopping && page && current && sent.every(m => isCovered(m, page)) && sent.map(m => m.state === 'pending' && <ConfirmTimer key={m.id} handle={name} id={m.id} />)}
      <div className="chat-column w-full shrink-0 flex flex-col gap-2 px-2 pt-1 chat-foot">
        {status === 'blocked' && <PromptCard session={session} visible={visible} focused={visible && focused} onOpenAgent={setOpenAgent} onSendAfter={page && !sending && !stopping ? first => void send(undefined, first) : null} />}
        {unsureAnswer !== null && status !== 'blocked' && <UnsureAnswer />}
        {alert && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-error)' }}>{alert}</p>
        )}
        {imagesUnsaved && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>
            The storage of the browser is full: a reload loses the images.
          </p>
        )}
        {/* While it is blocked, the card has the dialog, and only a refused message says something new. */}
        {!ended && (refused !== null || (status !== 'blocked' && (menu !== null || held !== null))) && (
          <TerminalNote
            handle={name} menu={status === 'blocked' ? null : menu} onLook={lookForMenu}
            text={refused ?? (held && (held.unsure ? 'Stopped. Your prompt can still be in the input box in Terminal.' : 'Stopped. The input box in Terminal holds unsent text. Send or delete it there.'))}
          />
        )}
        {/* Text goes only to the main agent. It stays mounted: a dictation can run. */}
        <div hidden={openAgent !== null} className={openAgent === null ? 'flex flex-col gap-2' : undefined}>
        <Composer
          handle={name}
          voice={voice}
          draft={draft}
          onDraftChange={text => { setError(null); setRefusal(null); updateChatSession(name, () => ({ draft: text, imageError: null })) }}
          images={images}
          uploading={uploading}
          items={page?.items ?? NO_ITEMS}
          onSend={() => { if (stopping) early.current = { draft, images, at: Date.now() }; else if (!isBusy) void submit() }}
          onStop={working ? () => void stop() : null}
          onTab={takeSuggestion}
          stopDisabled={isBusy || stoppedAt === stateKey}
          disabled={disabled}
          typeAhead={page !== null && status === 'blocked'}
          sending={isBusy}
          placeholder={status === 'blocked' ? 'Answer the agent first' : 'Message'}
          status={suggestion !== null && takeSuggestion
            ? <SuggestedReply text={suggestion} onTake={takeSuggestion} tabKey={!isMobile} />
            : <StatusLine session={session} ended={ended} reconnecting={failed && page !== null} onContinue={onContinue} />}
          enterSends={!isMobile}
          focused={visible && focused && !isMobile && page !== null && openAgent === null} focusAgain={composed}
          passive={passive}
        />
        <StatusBar key={name} handle={name} context={page ? { ...page.context, mode } : undefined} isIdle={status === 'idle'} ended={ended} onShowChanges={files.showChanges} onRefused={lookForMenu} />
        </div>
      </div>
    </div>
  )
}

/** A message that an idle agent has not logged after a while may be stuck in its
 *  input box. A busy agent queues it, so this is mounted only while it is idle. */
function ConfirmTimer({ handle, id }: { handle: string; id: number }) {
  useEffect(() => {
    const timer = setTimeout(() => updateChatSession(handle, s => ({
      sent: s.sent.map(m => (m.id === id ? { ...m, state: 'unconfirmed' } : m)),
    })), CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [handle, id])
  return null
}

function StatusLine({ session, ended, reconnecting, onContinue }: { session: AgentSession; ended: boolean; reconnecting: boolean } & Pick<ChatViewProps, 'onContinue'>): ReactNode {
  if (ended) {
    return (
      <>
        <StatusText color="var(--sol-text-faint)" text="Ended" />
        {onContinue && <ContinueButton className="shrink-0" title="Open this conversation again" onContinue={onContinue} />}
      </>
    )
  }
  if (session.status === 'starting') return <StatusText color="var(--sol-status-active)" text="Starting…" />
  if (session.status === 'crashed') {
    const code = session.exitCode === undefined ? '' : ` (exit ${session.exitCode})`
    return (
      <>
        <StatusText color="var(--sol-status-error)" text={`Crashed${code}`} />
        {onContinue && <ContinueButton className="shrink-0" title="A new session goes on from here" onContinue={onContinue} />}
      </>
    )
  }
  if (session.idleReason === 'limit') {
    return (
      <>
        <StatusText color="var(--sol-status-warning)" text="Usage limit" />
        {onContinue && <ContinueButton className="shrink-0" title="Go on when the limit is over" onContinue={onContinue} />}
      </>
    )
  }
  if (reconnecting) return <StatusText color="var(--sol-status-warning)" text="Reconnecting…" />
  return null
}

function StatusText({ color, text }: { color: string; text: string }) {
  return (
    <>
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
      <span className="truncate" style={{ color: 'var(--sol-text)' }}>{text}</span>
    </>
  )
}

/** It fills the draft and never sends. */
function SuggestedReply({ text, onTake, tabKey }: { text: string; onTake: () => void; tabKey: boolean }) {
  return (
    <button
      type="button"
      data-testid="chat-suggestion"
      title={text}
      aria-label={`Use suggested reply: ${text}`}
      onMouseDown={e => e.preventDefault()}
      onClick={onTake}
      className="chat-suggestion min-w-0 h-8 flex items-center gap-1.5 text-ui-md cursor-pointer"
    >
      <CornerDownLeft size={13} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{text}</span>
      {tabKey && <kbd className="shrink-0 px-1 text-ui-sm font-medium">Tab</kbd>}
    </button>
  )
}
