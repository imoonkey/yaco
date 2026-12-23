// The chat of one live agent session: its provider log as native text, and a
// composer that types into the same tmux session. Key it by session.
// -> See: doc/main/app/ui/chat-view.md
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { SquareTerminal } from 'lucide-react'
import { ApiError } from '../lib/apiError'
import { interruptSession, sendToSession } from '../hooks/useApi'
import type { AgentSession, BlockReason, SessionStatus } from '../types'
import { setAgentView } from './agentView'
import { Composer } from './Composer'
import { MessageList } from './MessageList'
import { getChatSession, joinDraft, updateChatSession, useChatSession } from './sessionStore'
import { unsettled, type Transcript } from './transcript'
import { useChatTranscript } from './useChatTranscript'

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

let nextId = 0

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface ChatViewProps {
  session: AgentSession
  isMobile: boolean
  /** False while the pane is a hidden tab. */
  visible: boolean
  /** This pane has the workspace focus. */
  focused: boolean
  /** Dictated text for the draft; a new `insertKey` is a new insert. */
  insertText?: string
  insertKey?: number
}

export function ChatView({ session, isMobile, visible, focused, insertText, insertKey }: ChatViewProps) {
  const { name, status } = session
  const { draft, sent, stoppedAt } = useChatSession(name)
  const [error, setError] = useState<string | null>(null)
  const [nearStart, setNearStart] = useState(false)
  const settle = useCallback((page: Transcript) => {
    updateChatSession(name, s => ({ sent: unsettled(s.sent, page), logId: page.logId }))
  }, [name])
  const { page, failed } = useChatTranscript(name, {
    visible,
    busy: status === 'processing' || sent.some(m => m.state !== 'unconfirmed'),
    wantOlder: nearStart,
    onRead: settle,
  })

  const lastItem = page?.items.at(-1)
  // After an interrupt the hooks can report `processing` for another minute.
  const working = page !== null && status === 'processing' && lastItem?.kind !== 'interrupted'

  // --- Send -----------------------------------------------------------------

  // Two sends at a time would type into one input box at the same time.
  const sending = sent.some(m => m.state === 'sending')

  const send = async () => {
    if (!page || sending) return
    const id = nextId++
    setError(null)
    updateChatSession(name, s => ({
      draft: '', sent: [...s.sent, { id, text: draft, state: 'sending', logId: page.logId, after: page.end }],
    }))
    try {
      await sendToSession(name, draft)
      updateChatSession(name, s => ({
        sent: s.sent.flatMap(m => {
          if (m.id !== id) return m
          // Confirmed on the way, or by nothing any more: the log changed.
          return m.seen || (m.logId !== null && m.logId !== s.logId) ? [] : { ...m, state: 'pending' as const }
        }),
      }))
    } catch (e) {
      // A request can fail after its text arrived, but a refusal comes before it.
      const refused = e instanceof ApiError && e.status === 409
      const delivered = !refused && getChatSession(name).sent.some(m => m.id === id && m.seen)
      updateChatSession(name, s => ({
        sent: s.sent.filter(m => m.id !== id), draft: delivered ? s.draft : joinDraft(draft, s.draft),
      }))
      if (delivered) return
      setError(`Not sent: ${errorText(e)}`)
    }
  }
  const dismiss = useCallback((id: number) => {
    updateChatSession(name, s => ({ sent: s.sent.filter(m => m.id !== id) }))
  }, [name])

  // --- Stop -----------------------------------------------------------------

  // One Escape for each state of the session: a second one opens the rewind dialog
  // of Claude.
  const stopKey = `${session.statusEnteredAt} ${lastItem?.key}`
  const stop = async () => {
    setError(null)
    updateChatSession(name, () => ({ stoppedAt: stopKey }))
    setTimeout(() => updateChatSession(name, s => ({
      stoppedAt: s.stoppedAt === stopKey ? null : s.stoppedAt,
    })), STOP_LOCK_MS)
    try {
      await interruptSession(name)
    } catch (e) {
      // 409: the turn ended before the tap arrived.
      if (!(e instanceof ApiError && e.status === 409)) setError(`Could not stop: ${errorText(e)}`)
    }
  }

  // --- Dictation ------------------------------------------------------------

  const insertedKey = useRef(insertKey)
  useEffect(() => {
    if (!insertText || insertedKey.current === insertKey) return
    insertedKey.current = insertKey
    updateChatSession(name, s => ({ draft: joinDraft(s.draft, insertText) }))
  }, [name, insertText, insertKey])

  return (
    <div data-terminal-surface data-testid="chat-view" className="h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
      {page
        ? <MessageList key={page.epoch} page={page} sent={sent} onNearStart={setNearStart} onDismiss={dismiss} />
        : (
          <div className="flex-1 flex items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            {failed ? 'Cannot load the chat. Trying again…' : 'Loading chat…'}
          </div>
        )}
      {status === 'idle' && sent.map(m => m.state === 'pending' && <ConfirmTimer key={m.id} handle={name} id={m.id} />)}
      <div className="chat-column w-full shrink-0 flex flex-col gap-2 px-2 pt-1 chat-foot">
        {status === 'blocked' && <BlockedCard session={session} />}
        {error && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-error)' }}>{error}</p>
        )}
        <Composer
          draft={draft}
          onDraftChange={text => { setError(null); updateChatSession(name, () => ({ draft: text })) }}
          onSend={() => void send()}
          onStop={working ? () => void stop() : null}
          stopDisabled={stoppedAt === stopKey}
          disabled={!page || !ACCEPTS_TEXT.has(status)}
          sending={sending}
          placeholder={status === 'blocked' ? 'Answer in Terminal first' : 'Message'}
          status={<StatusLine session={session} working={working} reconnecting={failed && page !== null} />}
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
