import { useState, useEffect, useRef, useCallback, createElement } from 'react'
import { toast } from 'sonner'
import { SquareTerminal, ListChecks } from 'lucide-react'
import { addSSEListener, readFailed, useSSERefresh } from './useSSE'
import { assertOk } from '../lib/apiError'
import { badgeColorVar, tierColor } from '../lib/attentionColors'
import { alertParts, identityKey } from '../lib/attentionContent'
import { isUserActive } from '../lib/userActive'
import { reportSeen, reportShown } from '../lib/webPush'
import { write } from '../lib/write'

// Mirrors `app/server/src/lib/attention-projection.ts`; the UI does not import the server.

export type AttentionTier = 'critical' | 'action' | 'handoff' | 'fyi'

export type AttentionType =
  | 'session_crashed'
  | 'session_blocked'
  | 'session_ask'
  | 'task_blocked'
  | 'session_idle'
  | 'session_limit'
  | 'task_done'

export type AttentionGroup = 'needs-you' | 'ready' | 'recent'

export type AttentionSubject =
  /** `task`: only while the name says nothing, because yaco made it. */
  | { kind: 'session'; project: string; sessionName: string; task?: string }
  | { kind: 'task'; project: string; taskId: string; sessionNames: string[] }
  | { kind: 'sessions'; project: string; sessions: { project: string; name: string }[] }

export interface AttentionItem {
  generation: string
  type: AttentionType
  tier: AttentionTier
  group: AttentionGroup
  subject: AttentionSubject
  title: string
  message: string
  answer?: string
  tsMs: number
  count: number
  interrupt: boolean
  /** A question of an agent that works on. */
  ask?: { options: { label: string; final?: true }[]; otherwise: string; reply: string }
}

export type BadgeColor = 'red' | 'orange' | 'yellow' | null

export interface AttentionBadge {
  count: number
  color: BadgeColor
}

export interface AttentionSnapshot {
  needsYou: AttentionItem[]
  ready: AttentionItem[]
  recentDone: { project: string; taskId: string }[]
  badgesByProject: Record<string, AttentionBadge>
  badgesBySession: Record<string, AttentionBadge>
  global: AttentionBadge
  /** `project::name` of the sessions whose permission request their parent has now. */
  withParent: string[]
}

export interface AttentionTaskIds {
  blocked: Set<string>
  done: Set<string>
}

export interface AttentionTarget {
  project: string
  sessionName: string
}

const EMPTY: AttentionSnapshot = {
  needsYou: [], ready: [], recentDone: [],
  badgesByProject: {}, badgesBySession: {}, global: { count: 0, color: null }, withParent: [],
}

/** A stale server can leave out an array, and the page must still render. */
function normalizeSnapshot(raw: Partial<AttentionSnapshot> | null | undefined): AttentionSnapshot {
  return {
    needsYou: Array.isArray(raw?.needsYou) ? raw.needsYou : [],
    ready: Array.isArray(raw?.ready) ? raw.ready : [],
    recentDone: Array.isArray(raw?.recentDone) ? raw.recentDone : [],
    badgesByProject: raw?.badgesByProject ?? {},
    badgesBySession: raw?.badgesBySession ?? {},
    global: raw?.global ?? { count: 0, color: null },
    withParent: Array.isArray(raw?.withParent) ? raw.withParent : [],
  }
}

async function fetchFeed(limit: number, signal?: AbortSignal): Promise<Partial<AttentionSnapshot> & { recent?: unknown }> {
  const res = await fetch(`/api/attention/feed?limit=${limit}`, signal ? { signal } : undefined)
  await assertOk(res)
  return res.json()
}

export async function fetchRecent(signal: AbortSignal): Promise<AttentionItem[]> {
  const { recent } = await fetchFeed(50, signal)
  return Array.isArray(recent) ? recent : []
}

async function post(path: 'ack' | 'clear' | 'dismiss', body: Record<string, string>): Promise<void> {
  await write('POST', `/api/attention/${path}`, body)
}

const BURST_MAX = 4

/** The session comes first, because a phone cuts the end. */
function osTitle(item: AttentionItem): string {
  return item.subject.kind === 'sessions' ? identityKey(item) : `${identityKey(item)} · ${item.subject.project}`
}

function kindIcon(item: AttentionItem) {
  return item.subject.kind === 'task' ? ListChecks : SquareTerminal
}

function hasPermission(): boolean {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

export function isAbout({ subject: s }: AttentionItem, target: AttentionTarget | null): boolean {
  if (!target || s.kind === 'sessions' || s.project !== target.project) return false
  return s.kind === 'session' ? s.sessionName === target.sessionName : s.sessionNames.includes(target.sessionName)
}

function isViewed(item: AttentionItem, target: AttentionTarget | null): boolean {
  return document.visibilityState === 'visible' && document.hasFocus() && isAbout(item, target)
}

export interface UseAttention {
  snapshot: AttentionSnapshot
  ackSession: (project: string, sessionName: string) => void
  ackTask: (project: string, taskId: string) => void
  clear: (project: string) => void
  dismissNeedsYou: (item: AttentionItem) => void
  /** Only from a gesture of the user, never on mount. */
  requestPermission: () => void
}

export function useAttention(
  activeTarget: AttentionTarget | null,
  onItemClick?: (item: AttentionItem) => void,
  onSpeak?: (items: AttentionItem[]) => void,
  /** Shows the items in one line, which names the first. False: it cannot now, and they get a toast. */
  onNotice?: (items: AttentionItem[]) => boolean,
): UseAttention {
  const [snapshot, setSnapshot] = useState<AttentionSnapshot>(EMPTY)

  // The same snapshot can come again, for example after a reconnect.
  const seenInterrupts = useRef<Set<string>>(new Set())

  const engagedAcks = useRef<Set<string>>(new Set())

  const onClickRef = useRef(onItemClick)
  useEffect(() => { onClickRef.current = onItemClick }, [onItemClick])
  const targetRef = useRef(activeTarget)
  useEffect(() => { targetRef.current = activeTarget }, [activeTarget])
  const onSpeakRef = useRef(onSpeak)
  useEffect(() => { onSpeakRef.current = onSpeak }, [onSpeak])
  const onNoticeRef = useRef(onNotice)
  useEffect(() => { onNoticeRef.current = onNotice }, [onNotice])

  const ackSession = useCallback((project: string, sessionName: string) => {
    post('ack', { scope: 'session', project, key: sessionName }).catch(() => { /* server resyncs via SSE */ })
  }, [])
  const ackTask = useCallback((project: string, taskId: string) => {
    post('ack', { scope: 'task', project, key: taskId }).catch(() => { /* server resyncs via SSE */ })
  }, [])
  const clear = useCallback((project: string) => {
    post('clear', { project }).catch(() => { /* server resyncs via SSE */ })
  }, [])

  const surfaceInterrupts = useCallback((fresh: AttentionItem[]) => {
    if (fresh.length === 0) return
    const visible = document.visibilityState === 'visible'

    // Also in a hidden tab: only the toast and the OS notification depend on that.
    const spoken = fresh.filter((item) => item.type !== 'session_limit')
    if (spoken.length > 0) onSpeakRef.current?.(spoken)

    // This device needs no push for what a page here has shown. An OS notification reports itself
    // from its `show` event below.
    if (visible) reportShown(fresh.map((item) => item.generation))

    const items = fresh.filter((item) => !isViewed(item, targetRef.current))
    const isLine = visible && items.length > 0 && onNoticeRef.current?.(items) === true
    // A burst does not name each one. The server keeps the push of a block.
    if (visible && isUserActive()) {
      const unnamed = new Set(items.slice(isLine ? 1 : BURST_MAX))
      reportSeen(fresh.filter((item) => !unnamed.has(item)).map((item) => item.generation))
    }
    if (items.length === 0 || isLine) return

    if (items.length === 1) {
      const item = items[0]
      const key = identityKey(item)
      const { state, text } = alertParts(item)
      const labelColor = badgeColorVar(tierColor(item.tier))
      if (visible) {
        toast.custom((id) =>
          createElement('div', {
            style: { padding: '11px 13px', cursor: 'pointer' },
            onClick: () => { toast.dismiss(id); onClickRef.current?.(item) },
          },
            createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 7 } },
              createElement(kindIcon(item), { size: 13, color: 'var(--sol-text-faint)', style: { flexShrink: 0 } }),
              createElement('span', {
                className: 'text-ui-sm font-semibold',
                style: { flex: 1, minWidth: 0, color: 'var(--sol-text-dark)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, key),
              createElement('span', {
                className: 'text-ui-2xs',
                style: { flexShrink: 0, maxWidth: 96, color: 'var(--sol-text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, item.subject.kind === 'sessions' ? '' : item.subject.project),
            ),
            createElement('div', {
              className: 'text-ui-lg',
              style: {
                marginTop: 4, lineHeight: 'var(--lh-normal)',
                display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                color: 'var(--sol-text-dark)',
              },
            },
              state && createElement('span', { className: 'font-semibold', style: { color: labelColor } }, state),
              state && text && ' — ',
              text,
            ),
          ),
        )
      } else if (hasPermission()) {
        const n = new Notification(osTitle(item), { body: [state, text].filter(Boolean).join(': '), tag: item.generation })
        n.onclick = () => { window.focus(); onClickRef.current?.(item); n.close() }
        n.onshow = () => reportShown([item.generation])
      }
      return
    }

    const title = `${items.length} agents need you`
    const shown = items.slice(0, BURST_MAX)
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
              alertParts(it).state && createElement('span', { className: 'font-semibold', style: { flexShrink: 0, color: badgeColorVar(tierColor(it.tier)) } }, alertParts(it).state),
              createElement('span', {
                style: { color: 'var(--sol-text-dark)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, osTitle(it)),
            ),
          ),
        ),
      ))
    } else if (hasPermission()) {
      const body = shown.map((it) => [alertParts(it).state, osTitle(it)].filter(Boolean).join(': ')).join('\n')
      const n = new Notification(title, { body, tag: 'attention-burst' })
      n.onshow = () => reportShown(items.map((it) => it.generation))
    }
  }, [])

  const ingest = useCallback((raw: Partial<AttentionSnapshot> | null | undefined) => {
    const next = normalizeSnapshot(raw)
    setSnapshot(next)

    const fresh: AttentionItem[] = []
    for (const item of [...next.needsYou, ...next.ready]) {
      if (!item.interrupt) continue
      if (seenInterrupts.current.has(item.generation)) continue
      seenInterrupts.current.add(item.generation)
      fresh.push(item)
    }
    surfaceInterrupts(fresh)
  }, [surfaceInterrupts])

  // An older answer must not replace a newer one, or a push.
  const feedReqVersion = useRef(0)

  const loadFeed = useCallback((signal?: AbortSignal) => {
    const version = ++feedReqVersion.current
    fetchFeed(0, signal)
      .then((feed) => {
        if (signal?.aborted) return
        // The page shows the item now, so the push that can still wait for this device is not
        // needed.
        if (document.visibilityState === 'visible') {
          const { needsYou, ready } = normalizeSnapshot(feed)
          reportShown([...needsYou, ...ready].map((item) => item.generation))
        }
        if (version !== feedReqVersion.current) return
        ingest(feed)
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        readFailed()
        console.warn('[useAttention] feed fetch failed:', err)
      })
  }, [ingest])

  useEffect(() => {
    const ctrl = new AbortController()
    loadFeed(ctrl.signal)
    return () => ctrl.abort()
  }, [loadFeed])

  // At a wake, and when the stream was away: a snapshot that it missed can hold an interrupt.
  useSSERefresh('attention', () => loadFeed())

  const dismissNeedsYou = useCallback((item: AttentionItem) => {
    const s = item.subject
    const key = s.kind === 'session' ? s.sessionName : s.kind === 'task' ? s.taskId : item.type
    // The server wants the exact generation: a stale click gets 409, and the refresh below shows
    // what is true.
    post('dismiss', { project: s.project, kind: s.kind, key, generation: item.generation })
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

  useEffect(() => {
    return addSSEListener('attention', (e) => {
      try {
        const snap = JSON.parse(e.data) as AttentionSnapshot
        feedReqVersion.current++
        ingest(snap)
      } catch { /* ignore malformed push */ }
    })
  }, [ingest])

  // A Ready row of the session on screen is acked. A Needs-you row never is: only the user
  // dismisses it.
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
    for (const item of snapshot.ready) {
      if (engagedAcks.current.has(item.generation)) continue
      if (!isViewed(item, activeTarget)) continue
      const s = item.subject
      if (s.kind === 'sessions') continue
      engagedAcks.current.add(item.generation)
      post('ack', { scope: s.kind, project: s.project, key: s.kind === 'session' ? s.sessionName : s.taskId })
        .catch(() => { engagedAcks.current.delete(item.generation) }) // The next snapshot sends it again.
    }
  }, [activeTarget, snapshot.ready, engagementTick])

  const requestPermission = useCallback(() => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    Notification.requestPermission().catch(() => { /* ignore */ })
  }, [])

  return { snapshot, ackSession, ackTask, clear, dismissNeedsYou, requestPermission }
}
