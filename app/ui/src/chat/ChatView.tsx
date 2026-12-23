// The chat of one live agent session: its provider log as native text, and a
// composer that types into the same tmux session. Key it by session.
// -> See: doc/main/app/ui/chat-view.md
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { CornerDownLeft, SquareTerminal } from 'lucide-react'
import { ApiError } from '../lib/apiError'
import { interruptSession, sendToSession } from '../hooks/useApi'
import type { AgentSession, BlockReason, SessionStatus } from '../types'
import { setAgentView } from './agentView'
import { Composer } from './Composer'
import { dictate } from './dictation'
import type { FileRef } from './filePaths'
import { MessageList } from './MessageList'
import { getChatSession, joinDraft, updateChatSession, useChatSession, type ChatSession } from './sessionStore'
import { isAnswered, isCovered, lastEvent, unsettled, type Transcript } from './transcript'
import { useChatTranscript } from './useChatTranscript'
import { useSuggestion } from './useSuggestion'
import type { ChatVoice } from './VoiceTake'

const CONFIRM_MS = 15_000
const STOP_LOCK_MS = 3000

const BLOCK_TITLE: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Asks if you trust this folder',
}

/** Text can go to the agent. A `blocked` session must not get any: a send ends with
 *  Enter, and in a permission dialog Enter approves the request. */
const ACCEPTS_TEXT = new Set<SessionStatus>(['processing', 'idle'])

/** Unique over reloads too, because sent messages outlive them. */
let nextId = Date.now()

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface ChatViewProps {
  session: AgentSession
  isMobile: boolean
  /** False while the pane is a hidden tab. */
  visible: boolean
  /** This pane has the workspace focus. */
  focused: boolean
  voice: ChatVoice
  /** Open a file that the chat names; `folder` is that of the session. Must be stable. */
  onOpenFile: (folder: string, file: FileRef) => void
}

export function ChatView({ session, isMobile, visible, focused, voice, onOpenFile }: ChatViewProps) {
  const { name, status, sessionPath } = session
  const { draft, sent, page: lastRead, stoppedAt, stopping, held } = useChatSession(name)
  const [error, setError] = useState<string | null>(null)
  const [nearStart, setNearStart] = useState(false)
  const settle = useCallback((page: Transcript) => {
    updateChatSession(name, s => ({
      sent: unsettled(s.sent, page), page, held: s.held && isAnswered(page, s.held) ? null : s.held,
    }))
  }, [name])
  // A visited chat does not hold its history in memory, unless a message waits for it.
  useEffect(() => () => updateChatSession(name, s => (s.sent.length > 0 ? {} : { page: null })), [name])
  const { page, failed } = useChatTranscript(name, {
    visible,
    busy: status === 'processing' || sent.some(m => m.state !== 'unconfirmed'),
    // What settles a message or the note after a Stop can be logged while the page is
    // away, further back than the newest page.
    wantOlder: nearStart || (lastRead !== null
      && (sent.some(m => !isCovered(m, lastRead)) || (held !== null && lastRead.start > held.end))),
    onRead: settle,
  })

  const lastItem = page ? lastEvent(page) : undefined
  // The prompt came back unanswered: Claude logs no interrupt, and stays `processing`.
  const returned = held?.status === (session.statusEnteredAt ?? '') && lastItem?.kind === 'user'
  // After an interrupt the hooks can report `processing` for another minute. A message
  // sent since then is new work, also when the log does not show it, as a `/compact`.
  const stopped = (lastItem?.kind === 'interrupted' || returned) && !sent.some(m => m.state === 'pending')
  const working = page !== null && status === 'processing' && !stopped

  // --- Send -----------------------------------------------------------------

  // One at a time: two sends would type into one input box, and the Escape of a Stop
  // could fall between a paste and its Enter.
  const sending = sent.some(m => m.state === 'sending')

  const send = async () => {
    if (!page || sending || stopping) return
    const id = nextId++
    setError(null)
    updateChatSession(name, s => ({
      held: null, draft: '', sent: [...s.sent, { id, text: draft, state: 'sending', queued: working, logId: page.logId, after: page.end }],
    }))
    /** What is open when the message itself has its answer. */
    const answered = (s: ChatSession) => {
      const open = s.sent.flatMap(m => (m.id !== id ? m : m.seen ? [] : { ...m, state: 'pending' as const }))
      return s.page ? unsettled(open, s.page) : open
    }
    try {
      await sendToSession(name, draft)
      updateChatSession(name, s => ({ sent: answered(s) }))
    } catch (e) {
      // A request can fail after its text arrived, but a refusal comes before it. A new
      // log says nothing about it.
      const now = getChatSession(name)
      const refused = e instanceof ApiError && e.status < 500
      const logId = now.sent.find(m => m.id === id)?.logId ?? null
      const sameLog = logId === null || logId === now.page?.logId
      const open = refused || !sameLog ? now.sent : answered(now)
      const delivered = !open.some(m => m.id === id)
      updateChatSession(name, s => ({
        sent: open.filter(m => m.id !== id), draft: delivered ? s.draft : joinDraft(draft, s.draft),
      }))
      if (!delivered) setError(`Not sent: ${errorText(e)}`)
    }
  }
  const dismiss = useCallback((id: number) => {
    updateChatSession(name, s => ({ sent: s.sent.filter(m => m.id !== id) }))
  }, [name])

  // --- Stop -----------------------------------------------------------------

  // One Escape for each state of the session: a second one opens the rewind dialog
  // of Claude.
  const stateKey = `${session.statusEnteredAt} ${lastItem?.key}`
  const stop = async () => {
    setError(null)
    updateChatSession(name, () => ({ stoppedAt: stateKey, stopping: true }))
    setTimeout(() => updateChatSession(name, s => ({
      stoppedAt: s.stoppedAt === stateKey ? null : s.stoppedAt,
    })), STOP_LOCK_MS)
    try {
      const { inputHeld } = await interruptSession(name)
      if (!inputHeld) return
      // What waited can be in that box now. If not, the log settles it.
      updateChatSession(name, s => ({
        held: { status: session.statusEnteredAt ?? '', logId: page?.logId ?? null, end: page?.end ?? 0 },
        sent: s.sent.map(m => (m.state === 'pending' ? { ...m, state: 'unconfirmed' } : m)),
      }))
    } catch (e) {
      // 409: the turn ended before the tap arrived.
      if (!(e instanceof ApiError && e.status === 409)) setError(`Could not stop: ${errorText(e)}`)
    } finally {
      updateChatSession(name, () => ({ stopping: false }))
    }
  }

  // --- Suggested reply -------------------------------------------------------

  const suggested = useSuggestion(name, visible && status === 'idle' ? session.statusEnteredAt ?? '' : null)
  // A take has the foot row, where the suggestion would be.
  const suggestion = draft === '' && sent.length === 0 && !failed && voice.session === null ? suggested : null
  // As dictated text, so that the caret goes to its end.
  const takeSuggestion = suggestion === null ? null : () => dictate(name, suggestion)

  return (
    <div data-terminal-surface data-testid="chat-view" className="h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
      {page
        ? (
          <MessageList
            key={page.epoch} page={page} sent={sent} busy={status === 'processing'} turnOpen={working || status === 'blocked'}
            folder={sessionPath} onOpenFile={file => onOpenFile(sessionPath!, file)} onNearStart={setNearStart} onDismiss={dismiss}
          />
        )
        : (
          <div className="flex-1 flex items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            {failed ? 'Cannot load the chat. Trying again…' : 'Loading chat…'}
          </div>
        )}
      {status === 'idle' && page && sent.every(m => isCovered(m, page)) && sent.map(m => m.state === 'pending' && <ConfirmTimer key={m.id} handle={name} id={m.id} />)}
      <div className="chat-column w-full shrink-0 flex flex-col gap-2 px-2 pt-1 chat-foot">
        {status === 'blocked' && <BlockedCard session={session} />}
        {error && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-error)' }}>{error}</p>
        )}
        {held !== null && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>
            Stopped. The input box in Terminal holds unsent text. Send or delete it there.
          </p>
        )}
        <Composer
          handle={name}
          voice={voice}
          draft={draft}
          onDraftChange={text => { setError(null); updateChatSession(name, () => ({ draft: text })) }}
          onSend={() => void send()}
          onStop={working ? () => void stop() : null}
          onTab={takeSuggestion}
          stopDisabled={sending || stopping || stoppedAt === stateKey}
          disabled={!page || !ACCEPTS_TEXT.has(status)}
          sending={sending || stopping}
          placeholder={status === 'blocked' ? 'Answer in Terminal first' : 'Message'}
          status={suggestion !== null && takeSuggestion
            ? <SuggestedReply text={suggestion} onTake={takeSuggestion} tabKey={!isMobile} />
            : <StatusLine session={session} working={working} reconnecting={failed && page !== null} />}
          enterSends={!isMobile}
          focused={visible && focused && !isMobile && page !== null}
        />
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

function StatusLine({ session, working, reconnecting }: { session: AgentSession; working: boolean; reconnecting: boolean }): ReactNode {
  if (reconnecting) return <StatusText color="var(--sol-status-warning)" text="Reconnecting…" />
  if (working) return <StatusText color="var(--sol-status-active)" text="Working…" pulse />
  if (session.status === 'starting') return <StatusText color="var(--sol-status-active)" text="Starting…" pulse />
  if (session.status === 'crashed') {
    const code = session.exitCode === undefined ? '' : ` (exit ${session.exitCode})`
    return <StatusText color="var(--sol-status-error)" text={`Crashed${code}`} />
  }
  return null
}

function StatusText({ color, text, pulse = false }: { color: string; text: string; pulse?: boolean }) {
  return (
    <>
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${pulse ? 'status-pulse' : ''}`} style={{ backgroundColor: color }} />
      <span className="truncate" style={{ color: 'var(--sol-text)' }}>{text}</span>
    </>
  )
}

/** It fills the draft and never sends. It sits in the foot row, which is empty while
 *  the agent is idle, so it moves nothing. */
function SuggestedReply({ text, onTake, tabKey }: { text: string; onTake: () => void; tabKey: boolean }) {
  return (
    <button
      type="button"
      data-testid="chat-suggestion"
      title={text}
      aria-label={`Use suggested reply: ${text}`}
      onMouseDown={e => e.preventDefault()} // The input keeps the focus.
      onClick={onTake}
      className="chat-suggestion min-w-0 h-8 flex items-center gap-1.5 text-ui-md cursor-pointer"
    >
      <CornerDownLeft size={13} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{text}</span>
      {tabKey && <kbd className="shrink-0 px-1 text-ui-sm font-medium">Tab</kbd>}
    </button>
  )
}

function BlockedCard({ session }: { session: AgentSession }) {
  return (
    <div role="alert" className="chat-blocked flex items-center gap-3 px-3 py-2.5">
      <div className="flex-1 min-w-0">
        <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
          {session.blockReason ? BLOCK_TITLE[session.blockReason] : 'Waits for you'}
        </p>
        {session.notice && <p className="chat-blocked-notice text-ui-md" style={{ color: 'var(--sol-text)' }}>{session.notice}</p>}
      </div>
      <button
        type="button"
        onClick={() => setAgentView('terminal')}
        className="chat-primary-button shrink-0 inline-flex items-center gap-1.5 px-3 h-8 text-ui-md font-medium cursor-pointer"
      >
        <SquareTerminal size={14} aria-hidden="true" /> Open Terminal
      </button>
    </div>
  )
}
