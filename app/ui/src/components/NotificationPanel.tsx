import { useState, useEffect, useRef } from 'react'
import { X, ListChecks } from 'lucide-react'
import { DialogShell, useDialogClose } from './DialogShell'
import { PushToggle } from './PushToggle'
import { StateMark, type StateKind } from './StateMark'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, stateLabel, noticeDisplay } from '../lib/attentionContent'
import { coalesce } from '../lib/refresh'
import { shortAge } from '../lib/shortAge'
import { fetchRecent, type AttentionItem, type AttentionSnapshot, type AttentionType } from '../hooks/useAttention'

const STATE_KIND: Record<AttentionType, StateKind> = {
  session_crashed: 'crashed',
  session_blocked: 'waits',
  task_blocked: 'waits',
  session_idle: 'your-turn',
  task_done: 'your-turn',
}

function PanelCloseButton() {
  const close = useDialogClose()
  return (
    <button onClick={close ?? undefined} className="cursor-pointer" style={{ color: 'var(--sol-text)' }}>
      <X size={14} />
    </button>
  )
}

/** The row of the session list, with the project in place of the provider. */
function Row({ item, muted, onClick, onDismiss }: {
  item: AttentionItem
  muted: boolean
  onClick: (item: AttentionItem) => void
  /** When provided, render a per-row dismiss (×) that tombstones this generation
   *  WITHOUT triggering the row's navigation (stops propagation). Needs-you only. */
  onDismiss?: (item: AttentionItem) => void
}) {
  const accent = muted ? null : tierColor(item.tier)
  const notice = noticeDisplay(item)
  const label = stateLabel(item)
  return (
    <div
      className="notif-row flex items-start gap-1.5 mx-1 pl-2 pr-1.5 py-1 pointer-coarse:py-2 rounded cursor-pointer text-ui-md hover:bg-sol-hover-bg"
      onClick={() => onClick(item)}
    >
      <StateMark kind={STATE_KIND[item.type]} label={label} muted={muted} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 h-[18px]">
          <span
            className={`truncate ${muted ? 'font-medium' : 'font-semibold'}`}
            style={{ color: muted ? 'var(--sol-text)' : 'var(--sol-text-dark)' }}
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
            <span className="truncate max-w-[96px]" title={item.subject.project}>{item.subject.project}</span>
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
        <div className="text-ui-sm line-clamp-2" style={{ color: muted ? 'var(--sol-text-faint)' : 'var(--sol-text)', lineHeight: 'var(--lh-tight)' }}>
          <span className="font-semibold" style={{ color: accent ? badgeColorVar(accent) : undefined }}>{label}</span>
          {notice && <> <span className="ml-0.5">{notice}</span></>}
        </div>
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
  onClickItem,
  onDismissItem,
}: {
  label: string
  /** The color of the number of rows; without it the header has no number. */
  tone?: string
  items: AttentionItem[]
  action?: React.ReactNode
  muted?: boolean
  onClickItem: (item: AttentionItem) => void
  onDismissItem?: (item: AttentionItem) => void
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
      {items.map(item => <Row key={item.generation} item={item} muted={muted} onClick={onClickItem} onDismiss={onDismissItem} />)}
    </div>
  )
}

const RETRY_MS = 5_000

/** The Recent rows, read when the panel opens and again after each new snapshot: the
 *  server sends one when Recent changes. `recent` is `null` before the first answer, and
 *  `current` is false while the rows can be older than the snapshot. */
function useRecent(snapshot: AttentionSnapshot): { recent: AttentionItem[] | null; current: boolean; failed: boolean } {
  const [read, setRead] = useState<{ rows: AttentionItem[]; snapshot: AttentionSnapshot } | null>(null)
  const [failed, setFailed] = useState(false)
  /** The snapshot on screen; `null` when the panel is closed. */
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
  onClear,
  onMarkAllRead,
  onClose,
}: {
  snapshot: AttentionSnapshot
  onClickItem: (item: AttentionItem) => void
  onDismissNeedsYou: (item: AttentionItem) => void
  onClear: (project: string) => void
  onMarkAllRead: () => void
  onClose: () => void
}) {
  const { needsYou, ready } = snapshot
  const { recent, current, failed } = useRecent(snapshot)

  // Force a re-render every 60s so relative timestamps stay fresh.
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 60_000)
    return () => clearInterval(id)
  }, [])

  const noRows = needsYou.length === 0 && ready.length === 0 && !recent?.length
  const empty = noRows && current
  const loading = recent === null || (noRows && !current)

  // Clearing Recent clears every project that has a recent row.
  const clearRecent = () => {
    for (const project of new Set(recent?.map(item => item.subject.project))) onClear(project)
  }

  // "Mark all read" clears both actionable sections (dismiss surfaced Needs-you +
  // ack Ready). Render it once, on the TOPMOST non-empty actionable section, so it
  // is reachable in a Needs-you-only snapshot (not just when Ready has rows).
  const markAllReadButton = (
    <button
      onClick={(e) => { e.stopPropagation(); onMarkAllRead() }}
      className="text-ui-sm cursor-pointer hover:underline"
      style={{ color: 'var(--sol-text)' }}
    >
      Mark all read
    </button>
  )

  return (
    <DialogShell
      onClose={onClose}
      overlay={false}
      animation="panel"
      className="absolute right-0 top-8 z-50 rounded-xl w-[340px] max-w-[calc(100vw-24px)] max-h-[min(440px,calc(100dvh-100px))] flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--sol-glass-bg)' }}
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
              onClickItem={onClickItem}
              onDismissItem={onDismissNeedsYou}
              action={needsYou.length > 0 ? markAllReadButton : undefined}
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
                  className="text-ui-sm cursor-pointer hover:underline"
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
