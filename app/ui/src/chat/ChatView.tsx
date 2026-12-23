// The chat of one live agent session: its provider log as native text, and a
// composer that types into the same tmux session. Key it by session.
// -> See: doc/main/app/ui/chat-view.md
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SquareTerminal } from 'lucide-react'
import { ApiError } from '../lib/apiError'
import { interruptSession, sendToSession } from '../hooks/useApi'
import type { AgentSession, BlockReason, SessionStatus } from '../types'
import { setAgentView } from './agentView'
import { Composer } from './Composer'
import { getDraft, joinDraft, setDraft, useDraft } from './drafts'
import { MessageList } from './MessageList'
import { openMessages, type SentMessage } from './transcript'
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
  const draft = useDraft(name)
  const [sent, setSent] = useState<SentMessage[]>([])
  const [sendError, setSendError] = useState<string | null>(null)
  // Whether sent messages wait on the log is known only from the page that this
  // rate reads, so it is state and not derived.
  const [waiting, setWaiting] = useState(false)
  const { page, failed, loadingOlder, loadOlder } = useChatTranscript(name, visible, status === 'processing' || waiting)
  const open = useMemo(() => openMessages(sent, page), [sent, page])
  if (waiting !== open.length > 0) setWaiting(open.length > 0)

  const lastItem = page?.items.at(-1)
  // After an interrupt the hooks can report `processing` for another minute.
  const working = status === 'processing' && lastItem?.kind !== 'interrupted'

  // --- Send -----------------------------------------------------------------

  const nextId = useRef(0)
  const updateSent = (id: number, change: (m: SentMessage) => SentMessage | null) =>
    setSent(messages => messages.flatMap(m => (m.id === id ? change(m) ?? [] : m)))

  const send = async () => {
    if (!page) return
    const id = nextId.current++
    setSendError(null)
    setDraft(name, '')
    setSent([...open, { id, text: draft, state: 'sending', logId: page.logId, after: page.end }])
    try {
      await sendToSession(name, draft)
      updateSent(id, m => ({ ...m, state: 'pending' }))
    } catch (e) {
      updateSent(id, () => null)
      setDraft(name, joinDraft(draft, getDraft(name)))
      setSendError(e instanceof Error ? e.message : String(e))
    }
  }
  const dismiss = useCallback((id: number) => setSent(messages => messages.filter(m => m.id !== id)), [])

  // A message that an idle agent has not logged after a while may be stuck in its
  // input box. A busy agent queues it, so the clock runs only while it is idle.
  const pendingIds = open.filter(m => m.state === 'pending').map(m => m.id).join()
  useEffect(() => {
    if (status !== 'idle' || pendingIds === '') return
    const ids = new Set(pendingIds.split(',').map(Number))
    const timer = setTimeout(() => {
      setSent(messages => messages.map(m => (ids.has(m.id) ? { ...m, state: 'unconfirmed' } : m)))
    }, CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [status, pendingIds])

  // --- Stop -----------------------------------------------------------------

  // One Escape for each state of the session: a second one opens the rewind dialog
  // of Claude.
  const stopKey = `${session.statusEnteredAt} ${lastItem?.key}`
  const [stoppedAt, setStoppedAt] = useState<string | null>(null)
  useEffect(() => {
    if (stoppedAt === null) return
    const timer = setTimeout(() => setStoppedAt(null), STOP_LOCK_MS)
    return () => clearTimeout(timer)
  }, [stoppedAt])
  const stop = async () => {
    setStoppedAt(stopKey)
    try {
      await interruptSession(name)
    } catch (e) {
      // 409: the turn ended before the tap arrived.
      if (!(e instanceof ApiError && e.status === 409)) setSendError(e instanceof Error ? e.message : String(e))
    }
  }

  // --- Dictation ------------------------------------------------------------

  const insertedKey = useRef(insertKey)
  useEffect(() => {
    if (!insertText || insertedKey.current === insertKey) return
    insertedKey.current = insertKey
    setDraft(name, joinDraft(getDraft(name), insertText))
  }, [name, insertText, insertKey])

  return (
    <div data-terminal-surface data-testid="chat-view" className="h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
      {page
        ? <MessageList page={page} open={open} loadingOlder={loadingOlder} onLoadOlder={loadOlder} onDismiss={dismiss} />
        : (
          <div className="flex-1 flex items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            {failed ? 'Cannot load the chat. Trying again…' : 'Loading chat…'}
          </div>
        )}
      <div className="chat-column w-full shrink-0 flex flex-col gap-2 px-2 pt-1 chat-foot">
        {status === 'blocked' && <BlockedCard session={session} />}
        {sendError && (
          <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-error)' }}>Not sent: {sendError}</p>
        )}
        <Composer
          draft={draft}
          onDraftChange={text => { setSendError(null); setDraft(name, text) }}
          onSend={() => void send()}
          onStop={working ? () => void stop() : null}
          stopDisabled={stoppedAt === stopKey}
          disabled={!page || !ACCEPTS_TEXT.has(status)}
          placeholder={status === 'blocked' ? 'Answer in Terminal first' : 'Message'}
          status={<StatusLine session={session} working={working} reconnecting={failed && page !== null} />}
          enterSends={!isMobile}
          focused={visible && focused && !isMobile && page !== null}
        />
      </div>
    </div>
  )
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
