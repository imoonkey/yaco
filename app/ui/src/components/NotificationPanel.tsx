import { useState, useEffect, useRef } from 'react'
import { X, ListChecks } from 'lucide-react'
import { DialogShell, useDialogClose } from './DialogShell'
import { AskOptions } from './AskOptions'
import { useArmed } from './useArmed'
import { showHidden } from '../chat/showHidden'
import { PushToggle } from './PushToggle'
import { StateMark, type StateKind } from './StateMark'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, stateLabel, noticeDisplay } from '../lib/attentionContent'
import { coalesce } from '../lib/refresh'
import { toastFailure } from '../lib/write'
import { continueStopped } from '../hooks/useApi'
import { shortAge } from '../lib/shortAge'
import { fetchRecent, type AttentionItem, type AttentionSnapshot, type AttentionType } from '../hooks/useAttention'

const STATE_KIND: Record<AttentionType, StateKind> = {
  session_crashed: 'crashed',
  session_blocked: 'waits',
  session_ask: 'waits',
  session_limit: 'stopped',
  task_blocked: 'waits',
  session_idle: 'your-turn',
  task_done: 'your-turn',
}

function PanelCloseButton() {
  const close = useDialogClose()
  return (
    <button onClick={close ?? undefined} aria-label="Close" className="touch-reach pointer-coarse:after:-inset-3! cursor-pointer" style={{ color: 'var(--sol-text)' }}>
      <X size={14} />
    </button>
  )
}

function ContinueButton({ sessions }: { sessions: { project: string; name: string }[] }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      await continueStopped(sessions.map(({ name }) => name))
    } catch (err) {
      toastFailure('continue all stopped sessions', err, 'continue-stopped')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={(e) => { e.stopPropagation(); void run() }}
      title={sessions.map(({ project, name }) => `${name} · ${project}`).join('\n')}
      className="mt-1.5 px-2 py-0.5 pointer-coarse:py-2 rounded text-ui-sm font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default"
      style={{ color: 'var(--sol-text-dark)', border: '1px solid var(--sol-border)', backgroundColor: 'var(--sol-subtle-bg)' }}
    >
      {busy ? 'Continuing…' : sessions.length === 1 ? 'Continue' : 'Continue all'}
    </button>
  )
}

function Row({ item, muted, armed, onClick, onDismiss, onWriteAnswer }: {
  item: AttentionItem
  muted: boolean
  armed: boolean
  onClick: (item: AttentionItem) => void
  onDismiss?: (item: AttentionItem) => void
  onWriteAnswer?: (item: AttentionItem) => void
}) {
  const accent = muted ? null : tierColor(item.tier)
  const notice = noticeDisplay(item)
  const label = stateLabel(item)
  return (
    <div
      className={`notif-row list-row flex items-start gap-1.5 mx-1 pl-2 pr-1.5 py-1 text-ui-md ${onDismiss ? 'pointer-coarse:py-2' : ''}`}
      onClick={() => onClick(item)}
    >
      <StateMark kind={STATE_KIND[item.type]} label={label} muted={muted} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 h-[18px]">
          <span
            className={`truncate ${muted ? 'font-medium' : 'font-semibold'}`}
            style={{ color: 'var(--sol-text)' }}
            title={identityKey(item)}
          >
            {identityKey(item)}
          </span>
          {item.count > 1 && (
            <span className="shrink-0 px-1 rounded text-ui-xs tabular-nums" style={{ color: 'var(--sol-text)', backgroundColor: 'var(--sol-subtle-bg)' }}>
              {item.count}
            </span>
          )}
          <span className="ml-auto shrink-0 flex items-center gap-1 text-ui-xs tabular-nums" style={{ color: 'var(--sol-text-faint)' }}>
            {item.subject.kind === 'task' && <ListChecks size={11} aria-label="Task" />}
            {item.subject.kind !== 'sessions' && <span className="truncate max-w-[96px]" title={item.subject.project}>{item.subject.project}</span>}
            <span className="min-w-[20px] text-right" title={`Since ${new Date(item.tsMs).toLocaleString()}`}>{shortAge(item.tsMs)}</span>
            {onDismiss && (
              <button
                type="button"
                aria-label="Dismiss"
                onClick={(e) => { e.stopPropagation(); onDismiss(item) }}
                className="session-action relative hover:bg-[var(--sol-subtle-bg-active)] pointer-coarse:w-9! pointer-coarse:h-9! pointer-coarse:-my-2"
              >
                <X size={12} />
              </button>
            )}
          </span>
        </div>
        {item.ask ? (
          <div className="text-ui-md [overflow-wrap:anywhere]" style={{ color: 'var(--sol-text-dark)', lineHeight: 'var(--lh-tight)' }}>{showHidden(item.message)}</div>
        ) : (
          <div className="text-ui-sm line-clamp-2" style={{ color: muted ? 'var(--sol-text-faint)' : 'var(--sol-text)', lineHeight: 'var(--lh-tight)' }}>
            <span className="font-semibold" style={{ color: accent ? badgeColorVar(accent) : undefined }}>{label}</span>
            {notice && <> <span className="ml-0.5">{notice}</span></>}
          </div>
        )}
        {item.ask && onWriteAnswer && <AskOptions item={item} ask={item.ask} armed={armed} onWrite={onWriteAnswer} />}
        {item.subject.kind === 'sessions' && <ContinueButton sessions={item.subject.sessions} />}
      </div>
    </div>
  )
}

function Section({
  label,
  tone,
  items,
  action,
  muted = false,
  armed = false,
  onClickItem,
  onDismissItem,
  onWriteAnswer,
}: {
  label: string
  tone?: string
  items: AttentionItem[]
  action?: React.ReactNode
  muted?: boolean
  armed?: boolean
  onClickItem: (item: AttentionItem) => void
  onDismissItem?: (item: AttentionItem) => void
  onWriteAnswer?: (item: AttentionItem) => void
}) {
  if (items.length === 0) return null
  return (
    <div className="pb-1.5">
      <div
        className="flex items-center gap-1.5 px-3 h-7 sticky top-0 z-10 text-ui-sm font-semibold"
        style={{ backgroundColor: 'var(--sol-editor-bg)', color: 'var(--sol-text-faint)' }}
      >
        <span>{label}</span>
        {tone && <span className="tabular-nums" style={{ color: tone }}>{items.length}</span>}
        <span className="ml-auto font-normal">{action}</span>
      </div>
      {items.map(item => <Row key={item.generation} item={item} muted={muted} armed={armed} onClick={onClickItem} onDismiss={onDismissItem} onWriteAnswer={onWriteAnswer} />)}
    </div>
  )
}

const RETRY_MS = 5_000

/** Read again after each new snapshot: the server sends one when Recent changes. `current` is
 * false while the rows can be older than the snapshot. */
function useRecent(snapshot: AttentionSnapshot): { recent: AttentionItem[] | null; current: boolean; failed: boolean } {
  const [read, setRead] = useState<{ rows: AttentionItem[]; snapshot: AttentionSnapshot } | null>(null)
  const [failed, setFailed] = useState(false)
  const snapshotRef = useRef<AttentionSnapshot | null>(null)
  // `coalesce` calls nothing during render.
  // eslint-disable-next-line react-hooks/refs
  const [refresh] = useState(() => coalesce(async (signal) => {
    const readFor = snapshotRef.current
    if (!readFor) return
    try {
      const rows = await fetchRecent(signal)
      if (signal.aborted) return
      setRead({ rows, snapshot: readFor })
      setFailed(false)
    } catch (err) {
      console.warn('[notifications] Recent read failed:', err)
      setFailed(true)
    }
  }))
  useEffect(() => {
    snapshotRef.current = snapshot
    void refresh()
    return () => { snapshotRef.current = null }
  }, [refresh, snapshot])
  useEffect(() => {
    if (!failed) return
    const id = setInterval(refresh, RETRY_MS)
    return () => clearInterval(id)
  }, [failed, refresh])
  return { recent: read?.rows ?? null, current: read?.snapshot === snapshot, failed }
}

export function NotificationPanel({
  snapshot,
  onClickItem,
  onDismissNeedsYou,
  onWriteAnswer,
  onClear,
  onMarkAllRead,
  onClose,
}: {
  snapshot: AttentionSnapshot
  onClickItem: (item: AttentionItem) => void
  onDismissNeedsYou: (item: AttentionItem) => void
  onWriteAnswer: (item: AttentionItem) => void
  onClear: (project: string) => void
  onMarkAllRead: () => void
  onClose: () => void
}) {
  const { needsYou, ready } = snapshot
  const armed = useArmed(needsYou.map(({ generation }) => generation).join('\n'))
  const { recent, current, failed } = useRecent(snapshot)

  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 60_000)
    return () => clearInterval(id)
  }, [])

  const noRows = needsYou.length === 0 && ready.length === 0 && !recent?.length
  const empty = noRows && current
  const loading = recent === null || (noRows && !current)

  const clearRecent = () => {
    for (const project of new Set(recent?.map(item => item.subject.project))) onClear(project)
  }

  // On the topmost section that has rows, so that it is there without a Ready row too.
  const markAllReadButton = (
    <button
      onClick={(e) => { e.stopPropagation(); onMarkAllRead() }}
      className="touch-reach pointer-coarse:after:-inset-y-1! text-ui-sm cursor-pointer hover:underline"
      style={{ color: 'var(--sol-text)' }}
    >
      Mark all read
    </button>
  )

  // On a phone the space below it is for a toast.
  return (
    <DialogShell
      onClose={onClose}
      overlay={false}
      animation="panel"
      className="absolute right-0 top-8 max-[500px]:fixed max-[500px]:right-3 max-[500px]:top-12 z-50 rounded-xl w-[340px] max-w-[calc(100vw-24px)] max-h-[min(440px,calc(100dvh-100px))] max-[500px]:max-h-[calc(100dvh-180px)] flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--sol-float-bg)' }}
    >
      <div className="flex items-center justify-between px-3 h-10 shrink-0" style={{ borderBottom: '1px solid var(--sol-border)' }}>
        <span className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
          Notifications
        </span>
        <PanelCloseButton />
      </div>

      <div className="flex-1 overflow-y-auto">
        {empty ? (
          <div className="px-3 py-6 text-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            Nothing needs you
          </div>
        ) : (
          <>
            <Section
              label="Needs you"
              tone="var(--sol-orange)"
              items={needsYou}
              armed={armed}
              onClickItem={onClickItem}
              onDismissItem={onDismissNeedsYou}
              onWriteAnswer={onWriteAnswer}
              action={ready.length > 0 || needsYou.some(item => !item.ask) ? markAllReadButton : undefined}
            />
            <Section
              label="Your turn"
              tone="var(--sol-yellow)"
              items={ready}
              onClickItem={onClickItem}
              action={needsYou.length === 0 && ready.length > 0 ? markAllReadButton : undefined}
            />
            <Section
              label="Recent"
              items={recent ?? []}
              muted
              onClickItem={onClickItem}
              action={(
                <button
                  onClick={(e) => { e.stopPropagation(); clearRecent() }}
                  className="touch-reach pointer-coarse:after:-inset-y-1! text-ui-sm cursor-pointer hover:underline"
                  style={{ color: 'var(--sol-text)' }}
                >
                  Clear
                </button>
              )}
            />
            {(failed || loading) && (
              <div className="px-3 py-2 text-center text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
                {failed ? 'Recent notifications did not load' : 'Loading recent notifications…'}
              </div>
            )}
          </>
        )}
      </div>
      <PushToggle />
    </DialogShell>
  )
}
