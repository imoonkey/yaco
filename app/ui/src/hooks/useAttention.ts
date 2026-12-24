import { useState, useEffect, useRef, useCallback, createElement } from 'react'
import { toast } from 'sonner'
import { SquareTerminal, ListChecks } from 'lucide-react'
import { addSSEListener, useSSERefresh } from './useSSE'
import { ApiError } from '../lib/apiError'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { identityKey, stateLabel, noticeDisplay } from '../lib/attentionContent'
import { reportShown } from '../lib/webPush'

// ── Client-local mirror of the server's AttentionSnapshot shape ────────────────
// Facet B is server-projected and pushed over the `attention` SSE event / served
// by `GET /api/attention/feed`. These types mirror the server contract
// (`app/server/src/lib/attention-projection.ts`); we deliberately do NOT import
// across packages (R4) — the client only consumes the JSON shape.

export type AttentionTier = 'critical' | 'action' | 'handoff' | 'fyi'

export type AttentionType =
  | 'session_crashed'
  | 'session_blocked'
  | 'task_blocked'
  | 'session_idle'
  | 'task_done'

export type AttentionGroup = 'needs-you' | 'ready' | 'recent'

export type AttentionSubject =
  | { kind: 'session'; project: string; sessionName: string }
  | { kind: 'task'; project: string; taskId: string; sessionNames: string[] }

export interface AttentionItem {
  generation: string
  type: AttentionType
  tier: AttentionTier
  group: AttentionGroup
  subject: AttentionSubject
  title: string
  message: string
  tsMs: number
  count: number
  interrupt: boolean
}

export type BadgeColor = 'red' | 'orange' | 'yellow' | null

export interface AttentionBadge {
  count: number
  color: BadgeColor
}

export interface AttentionSnapshot {
  needsYou: AttentionItem[]
  ready: AttentionItem[]
  recent: AttentionItem[]
  badgesByProject: Record<string, AttentionBadge>
  badgesBySession: Record<string, AttentionBadge>
  global: AttentionBadge
}

/** Task ids (for one project) the task graph chips off of: a `task_blocked` →
 *  blocked chip; a `task_done` → done chip. Derived from the snapshot. */
export interface AttentionTaskIds {
  blocked: Set<string>
  done: Set<string>
}

/** `/feed` adds the recent-history pagination cursor to the snapshot. The cursor
 *  is an opaque composite `"<tsMs>:<generation>"` string the server pages by; the
 *  client only round-trips it back as `before` (never parses it). */
interface AttentionFeed extends AttentionSnapshot {
  nextBefore: string | null
}

/** The session the user is currently attached to + viewing — the active-viewing
 *  target whose interrupts are suppressed and auto-acked (spec §5.5). */
export interface AttentionTarget {
  project: string
  sessionName: string
}

const EMPTY: AttentionSnapshot = {
  needsYou: [], ready: [], recent: [],
  badgesByProject: {}, badgesBySession: {}, global: { count: 0, color: null },
}

/** Coerce a (possibly partial/malformed) payload into the full snapshot shape.
 *  The cold feed and the SSE push are both external JSON; a missing array would
 *  crash `ingest` (it spreads `needsYou`/`ready`). Normalizing at the boundary
 *  keeps the app rendering even against a stale/empty server response. */
function normalizeSnapshot(raw: Partial<AttentionSnapshot> | null | undefined): AttentionSnapshot {
  return {
    needsYou: Array.isArray(raw?.needsYou) ? raw.needsYou : [],
    ready: Array.isArray(raw?.ready) ? raw.ready : [],
    recent: Array.isArray(raw?.recent) ? raw.recent : [],
    badgesByProject: raw?.badgesByProject ?? {},
    badgesBySession: raw?.badgesBySession ?? {},
    global: raw?.global ?? { count: 0, color: null },
  }
}

// ── HTTP helpers ───────────────────────────────────────────────────────────────

async function fetchFeed(limit?: number, before?: string, signal?: AbortSignal): Promise<AttentionFeed> {
  const params = new URLSearchParams()
  if (limit != null) params.set('limit', String(limit))
  if (before != null) params.set('before', before)
  const qs = params.toString()
  const res = await fetch(`/api/attention/feed${qs ? `?${qs}` : ''}`, signal ? { signal } : undefined)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, body)
  }
  return res.json()
}

async function postAck(scope: 'project' | 'session' | 'task', project: string, key?: string): Promise<void> {
  const body = key != null ? { scope, project, key } : { scope, project }
  const res = await fetch('/api/attention/ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const resBody = await res.json().catch(() => ({}))
    throw new ApiError(res.status, resBody)
  }
}

async function postClear(project: string): Promise<void> {
  const res = await fetch('/api/attention/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project }),
  })
  if (!res.ok) {
    const resBody = await res.json().catch(() => ({}))
    throw new ApiError(res.status, resBody)
  }
}

/** Generation-exact ACT dismiss. The server requires an exact `needsYou` match and
 *  returns 409 on a stale click (the row resolved/re-entered); the caller refreshes
 *  the snapshot either way (204 drops the row, 409 reconciles), so a 409 is not an
 *  error to surface — it throws and the caller swallows it. */
async function postDismiss(
  project: string,
  kind: 'session' | 'task',
  key: string,
  generation: string,
): Promise<void> {
  const res = await fetch('/api/attention/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, kind, key, generation }),
  })
  if (!res.ok) {
    const resBody = await res.json().catch(() => ({}))
    throw new ApiError(res.status, resBody)
  }
}

// ── Interrupt presentation ─────────────────────────────────────────────────────

/** Concise OS-notification title: identity-led, state as the suffix
 *  (`worker · Needs approval`). The notice goes in the body, so the title stays
 *  short. */
function osTitle(item: AttentionItem): string {
  return `${identityKey(item)} · ${stateLabel(item)}`
}

/** Kind glyph for the toast meta line — an agent session vs a task-graph node. */
function kindIcon(item: AttentionItem) {
  return item.subject.kind === 'task' ? ListChecks : SquareTerminal
}

function hasPermission(): boolean {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

export interface UseAttention {
  snapshot: AttentionSnapshot
  nextBefore: string | null
  loadMore: () => void
  ackProject: (project: string) => void
  ackSession: (project: string, sessionName: string) => void
  ackTask: (project: string, taskId: string) => void
  clear: (project: string) => void
  /** Dismiss a live ACT (Needs-you) row by its exact generation (POST
   *  `/attention/dismiss`); refreshes the feed on completion (204 drops the row,
   *  409 means it resolved/re-entered — reconciled quietly). */
  dismissNeedsYou: (item: AttentionItem) => void
  /** Request OS notification permission. Call ONLY from a user gesture (the bell);
   *  NEVER on mount (M13). No-op when unsupported / already decided. */
  requestPermission: () => void
  /** Current OS notification permission, or 'unsupported'. */
  permission: NotificationPermission | 'unsupported'
}

/**
 * Hidden-tab-safe Facet B consumer (spec §5.4, §5.5; eng-design §6 T7).
 *
 *  - Cold mount: `GET /api/attention/feed` for the initial snapshot.
 *  - Live: subscribe to the `attention` SSE event DIRECTLY (delivered even while
 *    `document.hidden`, unlike the polling hook) and replace the snapshot.
 *  - Interrupts: a newly-seen `interrupt` item fires a toast (visible) or an OS
 *    `new Notification` (hidden) — coalesced per generation, a burst collapsed to
 *    one summary (§10.5).
 *  - Active-viewing guard: when the user is visible && window-focused && attached
 *    to a target session, its interrupt is suppressed and its generation auto-acked
 *    (server records it monotonically; the live dot is unaffected).
 *
 * @param activeTarget the session the user is attached to + viewing (or null).
 * @param onItemClick  optional routing invoked when an interrupt is clicked.
 * @param onSpeak      optional voice read-back invoked with the freshly-surfaced
 *   items, regardless of tab visibility (audio is not foreground-gated) — see `useSpeech`.
 */
export function useAttention(
  activeTarget: AttentionTarget | null,
  onItemClick?: (item: AttentionItem) => void,
  onSpeak?: (items: AttentionItem[]) => void,
): UseAttention {
  const [snapshot, setSnapshot] = useState<AttentionSnapshot>(EMPTY)
  const [nextBefore, setNextBefore] = useState<string | null>(null)
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  )

  // Generations we've already interrupted for — dedupe so a reconnect / re-projection
  // re-pushing the same snapshot never re-toasts (§10.5).
  const seenInterrupts = useRef<Set<string>>(new Set())

  // Generations we've already auto-acked from the active-viewing engage path (F3)
  // so a re-render / re-push doesn't re-POST the same ack before the refresh
  // removes it from Ready.
  const engagedAcks = useRef<Set<string>>(new Set())

  // Keep the active target + click handler in refs so the SSE listener effect
  // (registered once) always reads the latest without re-subscribing.
  const activeTargetRef = useRef(activeTarget)
  useEffect(() => { activeTargetRef.current = activeTarget }, [activeTarget])
  const onClickRef = useRef(onItemClick)
  useEffect(() => { onClickRef.current = onItemClick }, [onItemClick])
  const onSpeakRef = useRef(onSpeak)
  useEffect(() => { onSpeakRef.current = onSpeak }, [onSpeak])

  const ackSession = useCallback((project: string, sessionName: string) => {
    postAck('session', project, sessionName).catch(() => { /* server resyncs via SSE */ })
  }, [])
  const ackProject = useCallback((project: string) => {
    postAck('project', project).catch(() => { /* server resyncs via SSE */ })
  }, [])
  const ackTask = useCallback((project: string, taskId: string) => {
    postAck('task', project, taskId).catch(() => { /* server resyncs via SSE */ })
  }, [])
  const clear = useCallback((project: string) => {
    postClear(project).catch(() => { /* server resyncs via SSE */ })
  }, [])

  /** visible && window-focused && this is the attached session (spec §5.5, M10). */
  const isActivelyViewing = useCallback((item: AttentionItem): boolean => {
    const target = activeTargetRef.current
    if (!target) return false
    if (document.visibilityState !== 'visible') return false
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false
    const s = item.subject
    if (s.kind === 'session') return s.project === target.project && s.sessionName === target.sessionName
    return s.project === target.project && s.sessionNames.includes(target.sessionName)
  }, [])

  /** Fire a toast (visible) or one OS notification (hidden) for a batch of newly
   *  interrupting items. A burst collapses to a single summary (§10.5). */
  const surfaceInterrupts = useCallback((items: AttentionItem[]) => {
    if (items.length === 0) return
    const visible = document.visibilityState === 'visible'

    // Voice read-back fires regardless of tab visibility: audio can play in a
    // background tab once the engine is primed, and a hidden tab is exactly when
    // hearing the reply matters most. The visible/hidden split below only governs
    // the VISUAL surface (in-app toast vs OS notification), never the audio.
    onSpeakRef.current?.(items)

    // This device needs no push for what a page here has shown. A toast is certain;
    // an OS notification reports itself from its `show` event below.
    if (visible) reportShown(items.map((item) => item.generation))

    if (items.length === 1) {
      const item = items[0]
      const key = identityKey(item)
      const label = stateLabel(item)
      const notice = noticeDisplay(item)
      const labelColor = badgeColorVar(tierColor(item.tier))
      if (visible) {
        toast.custom((id) =>
          createElement('div', {
            style: { padding: '11px 13px', cursor: 'pointer' },
            onClick: () => { toast.dismiss(id); onClickRef.current?.(item) },
          },
            // Scan line: kind glyph + identity anchor it, project demoted to faint meta.
            createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 7 } },
              createElement(kindIcon(item), { size: 13, color: 'var(--sol-text-faint)', style: { flexShrink: 0 } }),
              createElement('span', {
                className: 'text-ui-sm font-semibold',
                style: { flex: 1, minWidth: 0, color: 'var(--sol-text-dark)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, key),
              createElement('span', {
                className: 'text-ui-2xs',
                style: { flexShrink: 0, color: 'var(--sol-text-faint)' },
              }, item.subject.project),
            ),
            // Content (the hero): colored state lead-in + the captured notice. Clamp
            // to 3 lines so a long notice (~200 chars) can't blow up the toast.
            createElement('div', {
              className: 'text-ui-lg',
              style: {
                marginTop: 4, lineHeight: 'var(--lh-normal)',
                display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                color: 'var(--sol-text-dark)',
              },
            },
              createElement('span', { className: 'font-semibold', style: { color: labelColor } }, label),
              notice ? ` — ${notice}` : '',
            ),
          ),
        )
      } else if (hasPermission()) {
        const n = new Notification(osTitle(item), { body: notice || undefined, tag: item.generation })
        n.onclick = () => { window.focus(); onClickRef.current?.(item); n.close() }
        n.onshow = () => reportShown([item.generation])
      }
      return
    }

    // Burst → one summary (don't spam): each agent as state + identity.
    const title = `${items.length} agents need you`
    const shown = items.slice(0, 4)
    if (visible) {
      toast.custom(() => createElement('div', { style: { padding: '11px 13px' } },
        createElement('div', { className: 'text-ui-md font-semibold', style: { color: 'var(--sol-text-dark)' } }, title),
        createElement('div', { style: { marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 } },
          ...shown.map((it) =>
            createElement('div', {
              key: it.generation,
              className: 'text-ui-sm',
              style: { display: 'flex', alignItems: 'center', gap: 7 },
            },
              createElement(kindIcon(it), { size: 12, color: 'var(--sol-text-faint)', style: { flexShrink: 0 } }),
              createElement('span', { className: 'font-semibold', style: { flexShrink: 0, color: badgeColorVar(tierColor(it.tier)) } }, stateLabel(it)),
              createElement('span', {
                style: { color: 'var(--sol-text-dark)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, identityKey(it)),
            ),
          ),
        ),
      ))
    } else if (hasPermission()) {
      const body = shown.map((it) => osTitle(it)).join('\n')
      const n = new Notification(title, { body, tag: 'attention-burst' })
      n.onshow = () => reportShown(items.map((it) => it.generation))
    }
  }, [])

  /** Replace the snapshot + process interrupts (the single ingest point for both
   *  the cold feed and live SSE pushes). Normalizes the payload so a partial /
   *  malformed response can't crash the render. */
  const ingest = useCallback((raw: Partial<AttentionSnapshot> | null | undefined) => {
    const next = normalizeSnapshot(raw)
    setSnapshot(next)

    const fresh: AttentionItem[] = []
    for (const item of [...next.needsYou, ...next.ready]) {
      if (!item.interrupt) continue
      if (seenInterrupts.current.has(item.generation)) continue
      seenInterrupts.current.add(item.generation)
      // Viewing a REVIEW row reads it: ack the subject's own scope so a task
      // interrupt clears the TASK watermark, not a session one; record the
      // generation so the F3 engage-ack effect doesn't re-POST the same ack. An
      // ACT row (crashed/blocked Needs-you) is never auto-acked — dismiss is a
      // generation tombstone the user owns (design §"Active-viewing must not
      // auto-dismiss ACT"). Either way the item still surfaces (toast + foreground
      // read-back) like any other interrupt.
      if (isActivelyViewing(item) && item.group === 'ready') {
        engagedAcks.current.add(item.generation)
        if (item.subject.kind === 'session') ackSession(item.subject.project, item.subject.sessionName)
        else ackTask(item.subject.project, item.subject.taskId)
      }
      fresh.push(item)
    }
    surfaceInterrupts(fresh)
  }, [isActivelyViewing, ackSession, ackTask, surfaceInterrupts])

  const ingestRef = useRef(ingest)
  useEffect(() => { ingestRef.current = ingest }, [ingest])

  // F4: version full-snapshot refreshes so an out-of-order stale refetch never
  // overwrites a newer one. Only the before==null (full snapshot) path is
  // versioned; pagination (before != null) appends and must not be invalidated.
  const feedReqVersion = useRef(0)

  // Cold mount: initial feed fetch.
  const loadFeed = useCallback((before?: string, signal?: AbortSignal) => {
    const version = before == null ? ++feedReqVersion.current : 0
    fetchFeed(undefined, before, signal)
      .then((feed) => {
        if (signal?.aborted) return
        const { nextBefore: nb, ...snap } = feed
        if (before == null) {
          // The page was opened or came back after the interrupt, and shows the item
          // now: the push that can still wait for this device is not needed.
          if (document.visibilityState === 'visible') {
            const { needsYou, ready } = normalizeSnapshot(snap)
            reportShown([...needsYou, ...ready].map((item) => item.generation))
          }
          // Ignore a stale full-snapshot refresh that resolved after a newer one, or
          // after a push.
          if (version !== feedReqVersion.current) return
          ingestRef.current(snap)
          setNextBefore(nb)
        } else {
          // Pagination: append older recent rows, advance the cursor.
          const older = Array.isArray(snap.recent) ? snap.recent : []
          setSnapshot((prev) => ({ ...prev, recent: [...prev.recent, ...older] }))
          setNextBefore(nb)
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        console.warn('[useAttention] feed fetch failed:', err)
      })
  }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    loadFeed(undefined, ctrl.signal)
    return () => ctrl.abort()
  }, [loadFeed])

  // The stream was away: a snapshot that it missed can hold an interrupt.
  useSSERefresh('attention', loadFeed)

  const nextBeforeRef = useRef(nextBefore)
  useEffect(() => { nextBeforeRef.current = nextBefore }, [nextBefore])
  const loadMore = useCallback(() => {
    if (nextBeforeRef.current == null) return
    loadFeed(nextBeforeRef.current)
  }, [loadFeed])

  // Dismiss a live ACT (Needs-you) row by its EXACT generation. Maps the row's
  // subject → `{ project, kind, key }` and POSTs `/attention/dismiss` with its
  // generation. On 204 we optimistically remove the clicked row and drop the bell
  // badge by one immediately — so "× drops the badge by one" holds even if the SSE
  // push / feed reconcile lags — THEN loadFeed() reconciles the authoritative
  // snapshot. On 409 the row had resolved/re-entered: skip the optimistic drop and
  // let the refresh restore truth. Either way a 409 is reconciled silently.
  const dismissNeedsYou = useCallback((item: AttentionItem) => {
    const s = item.subject
    const key = s.kind === 'session' ? s.sessionName : s.taskId
    postDismiss(s.project, s.kind, key, item.generation)
      .then(() => {
        setSnapshot((prev) => {
          const needsYou = prev.needsYou.filter((it) => it.generation !== item.generation)
          if (needsYou.length === prev.needsYou.length) return prev
          return { ...prev, needsYou, global: { ...prev.global, count: Math.max(0, prev.global.count - 1) } }
        })
      })
      .catch(() => { /* 409 stale (resolved/re-entered) or transient — refresh is truth */ })
      .finally(() => loadFeed())
  }, [loadFeed])

  // Live: the `attention` SSE push (hidden-safe). Registered once. The push is a
  // first-page feed, so it resets Recent + its cursor exactly like a refresh.
  useEffect(() => {
    return addSSEListener('attention', (e) => {
      try {
        const { nextBefore: nb, ...snap } = JSON.parse(e.data) as AttentionFeed
        feedReqVersion.current++
        ingestRef.current(snap)
        setNextBefore(nb ?? null)
      } catch { /* ignore malformed push */ }
    })
  }, [])

  // F3 — Engaging a session clears its pending "your turn". When the user is
  // actively viewing a target (attached + visible + window-focused), ack any
  // pending Ready item whose subject is that target: a session_idle for the
  // target → ackSession; a task_* bound to the target → ackTask. Acks each
  // generation once (it disappears after the F2/F4 refresh anyway).
  //
  // `engagementTick` re-fires this effect on window focus / visibility regain,
  // so gaining focus on an already-attached session clears its pending "your
  // turn" — the data deps alone wouldn't catch a pure focus change.
  const [engagementTick, setEngagementTick] = useState(0)
  useEffect(() => {
    const bump = () => setEngagementTick((t) => t + 1)
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', bump)
    return () => {
      window.removeEventListener('focus', bump)
      document.removeEventListener('visibilitychange', bump)
    }
  }, [])
  useEffect(() => {
    if (!activeTarget) return
    if (document.visibilityState !== 'visible') return
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return
    for (const item of snapshot.ready) {
      if (engagedAcks.current.has(item.generation)) continue
      const s = item.subject
      const matches = s.kind === 'session'
        ? s.project === activeTarget.project && s.sessionName === activeTarget.sessionName
        : s.project === activeTarget.project && s.sessionNames.includes(activeTarget.sessionName)
      if (!matches) continue
      engagedAcks.current.add(item.generation)
      if (s.kind === 'session') ackSession(s.project, s.sessionName)
      else ackTask(s.project, s.taskId)
    }
  }, [activeTarget, snapshot.ready, ackSession, ackTask, engagementTick])

  // F4 — Refresh the feed on `ui-state:changed` (an ack/clear/pin advanced a
  // watermark server-side). This reflects the acting client's own ack promptly
  // and covers cross-device; it is belt-and-suspenders with F2's `attention`
  // push (both converge on the same snapshot idempotently).
  useEffect(() => {
    return addSSEListener('ui-state:changed', () => loadFeed())
  }, [loadFeed])

  // On visibilitychange → visible, refetch the feed (SSE force-reconnect lives in
  // useSSE). Cross-device acks/clears land too.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') loadFeed()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [loadFeed])

  const requestPermission = useCallback(() => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    Notification.requestPermission().then((p) => setPermission(p)).catch(() => { /* ignore */ })
  }, [])

  return { snapshot, nextBefore, loadMore, ackProject, ackSession, ackTask, clear, dismissNeedsYou, requestPermission, permission }
}
