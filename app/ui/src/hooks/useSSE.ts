import { useEffect, useRef } from 'react'

type SSEListener = (event: MessageEvent) => void

let source: EventSource | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let backoffMs = 1000
const MAX_BACKOFF_MS = 4000
/** A stream that is silent for this long is dead, also without an error, as when the
 *  machine of the server sleeps. The server sends a heartbeat each 30 s. */
const OPEN_LIMIT_MS = 10_000
const SILENT_LIMIT_MS = 70_000
let watchdog: ReturnType<typeof setTimeout> | undefined

const listeners = new Map<string, Set<SSEListener>>()
/** What a refresh signal is about: one worktree of a project, or all of the project when
 *  there is no `worktree`. */
interface SignalScope { project: string; worktree?: string }
/** What a hook shows. `worktree` null is the primary checkout; without it, the hook reads
 *  the signals of all worktrees of the project. */
export interface RefreshScope { project: string | null; worktree?: string | null }

/** `scopes` is undefined for a signal to all. */
type RefreshCallback = (scopes?: SignalScope[]) => void
const refreshCallbacks = new Map<string, Set<RefreshCallback>>()
/** One for each different signal. */
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A change in the primary also concerns its worktrees: they share its git data, and can
 *  link to its files. */
function concerns(shown: RefreshScope, signal: SignalScope): boolean {
  if (signal.project !== shown.project) return false
  return signal.worktree === undefined || shown.worktree === undefined || signal.worktree === shown.worktree
}

function fireChannel(channel: string, scopes?: SignalScope[]): void {
  const cbs = refreshCallbacks.get(channel)
  if (cbs) for (const cb of cbs) cb(scopes)
}

function debouncedFireChannel(channel: string, scopes?: SignalScope[]): void {
  const key = JSON.stringify([channel, scopes])
  const existing = refreshTimers.get(key)
  if (existing) clearTimeout(existing)
  refreshTimers.set(key, setTimeout(() => {
    refreshTimers.delete(key)
    fireChannel(channel, scopes)
  }, 150))
}

function closeSource() {
  clearTimeout(watchdog)
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  for (const timer of refreshTimers.values()) clearTimeout(timer)
  refreshTimers.clear()
  if (source) { source.close(); source = null }
}

function scheduleReconnect() {
  if (reconnectTimer) return
  const jitter = backoffMs + Math.random() * backoffMs
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    getSource()
  }, jitter)
  backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS)
}

function getSource(): EventSource {
  if (source && source.readyState !== EventSource.CLOSED) return source

  // Close old source explicitly before creating a new one
  closeSource()

  const es = new EventSource('/api/notifications/stream?scoped=1')
  source = es

  const fail = () => {
    // Only act if this is still the active source
    if (source !== es) return
    closeSource()
    scheduleReconnect()
  }
  const watch = (limitMs: number) => {
    clearTimeout(watchdog)
    watchdog = setTimeout(fail, limitMs)
  }
  watch(OPEN_LIMIT_MS)
  es.addEventListener('heartbeat', () => watch(SILENT_LIMIT_MS))

  es.addEventListener('open', () => {
    watch(SILENT_LIMIT_MS)
    // Successful connection — reset backoff
    backoffMs = 1000
    // Fire all refresh callbacks (state may have changed while disconnected)
    for (const cbs of refreshCallbacks.values()) {
      for (const cb of cbs) cb()
    }
  })

  // Route events to registered listeners
  es.addEventListener('refresh', (e) => {
    const channel = (e as MessageEvent).data
    debouncedFireChannel(channel)
  })
  es.addEventListener('refresh:scoped', (e) => {
    const { channel, scopes } = JSON.parse((e as MessageEvent).data) as { channel: string; scopes: SignalScope[] }
    debouncedFireChannel(channel, scopes)
  })

  // These go to their listeners at once, with no debounce and also in a hidden
  // document: a backgrounded tab fires OS interrupts from `attention`.
  for (const event of ['ui-state:changed', 'attention', 'chat']) {
    es.addEventListener(event, (e) => {
      const set = listeners.get(event)
      if (set) for (const fn of set) fn(e as MessageEvent)
    })
  }

  // Disable EventSource auto-reconnect: close on error, reconnect manually with backoff.
  // This prevents the built-in reconnect from re-firing 'open' handlers on an
  // existing EventSource, which would cause duplicate refresh storms.
  es.onerror = fail

  return es
}

/** Replace the stream, also one that looks open or waits for its next try. The `open` of
 *  the new one fires all refresh callbacks. */
function reconnectNow(): void {
  if (!(source || reconnectTimer)) return
  closeSource()
  getSource()
}

// After sleep, a screen lock or a change of the network, a stream can be dead with no
// error. Guarded so that importing this module is safe in node-env unit tests, which
// pull it in through the panel registry.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnectNow() })
  window.addEventListener('online', reconnectNow)
}

/** Listen for a specific SSE event type */
export function addSSEListener(event: string, fn: SSEListener): () => void {
  getSource()
  let set = listeners.get(event)
  if (!set) { set = new Set(); listeners.set(event, set) }
  set.add(fn)
  return () => { set!.delete(fn) }
}

/** Register a callback to fire when a refresh signal arrives for a channel.
 *  With `scope`, a signal that names only other projects or worktrees is skipped.
 *  Uses a stable wrapper so the effect only runs once per channel, even if
 *  the callback identity changes between renders. */
export function useSSERefresh(channel: string, callback: () => void, scope?: RefreshScope): void {
  const latest = useRef({ callback, scope })
  useEffect(() => { latest.current = { callback, scope } })

  useEffect(() => {
    if (!channel) return
    getSource()
    const wrapper: RefreshCallback = (scopes) => {
      const { callback, scope } = latest.current
      if (!scope || !scopes || scopes.some(signal => concerns(scope, signal))) callback()
    }
    let set = refreshCallbacks.get(channel)
    if (!set) { set = new Set(); refreshCallbacks.set(channel, set) }
    set.add(wrapper)
    return () => { set!.delete(wrapper) }
  }, [channel]) // only re-register if channel changes
}
