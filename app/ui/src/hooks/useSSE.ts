import { useEffect, useRef, useState } from 'react'
import { doubtConnection, resendUnanswered } from '../lib/liveFetch'

type SSEListener = (event: MessageEvent) => void

/** A WebSocket: a browser opens at most 6 HTTP/1.1 connections to a server for all its pages, and
 * does not count this one. */
let source: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let backoffMs = 1000
/** The hooks asked for their data at this time (`performance.now()`), and the first socket after it
 * opens needs only the signals since then. Null: the data can be older. */
let askedAt: number | null = 0
/** The server remembers its signals for 60 s. */
const MISSED_LIMIT_MS = 50_000
/** The question for missed events can reach the server this much later than the requests. */
const TRAVEL_MS = 2000
const MAX_BACKOFF_MS = 4000
/** A stream that is silent for this long is dead, also without an error, as when the machine of
 * the server sleeps. The server sends a heartbeat each 30 s. */
const OPEN_LIMIT_MS = 10_000
const SILENT_LIMIT_MS = 70_000
let watchdog: ReturnType<typeof setTimeout> | undefined

const listeners = new Map<string, Set<SSEListener>>()
/** Without `worktree` it is about all of the project. */
interface SignalScope { project: string; worktree?: string }
/** `worktree` null is the primary checkout; without it, all worktrees of the project. */
export interface RefreshScope { project: string | null; worktree?: string | null }

type RefreshCallback = (scopes?: SignalScope[]) => void
const refreshCallbacks = new Map<string, Set<RefreshCallback>>()
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A change in the primary also concerns its worktrees: they share its git data, and can link to
 * its files. */
function concerns(shown: RefreshScope, signal: SignalScope): boolean {
  if (signal.project !== shown.project) return false
  return signal.worktree === undefined || shown.worktree === undefined || signal.worktree === shown.worktree
}

const shown = new Map<symbol, { project: string; worktree: string }>()
let sentShown = '[]'

/** The server keeps the watch of a worktree while a page shows it. */
function sendShown(): void {
  if (source?.readyState !== WebSocket.OPEN) return
  const all = JSON.stringify([...new Map([...shown.values()].map(s => [JSON.stringify(s), s])).values()])
  if (all === sentShown) return
  sentShown = all
  source.send(`{"shown":${all}}`)
}

function show(project: string, worktree: string): () => void {
  const id = Symbol()
  shown.set(id, { project, worktree })
  queueMicrotask(sendShown) // Several hooks change in one commit.
  return () => {
    shown.delete(id)
    queueMicrotask(sendShown)
  }
}

function debouncedFireChannel(channel: string, scopes?: SignalScope[]): void {
  const key = JSON.stringify([channel, scopes])
  const existing = refreshTimers.get(key)
  if (existing) clearTimeout(existing)
  refreshTimers.set(key, setTimeout(() => {
    refreshTimers.delete(key)
    refreshCallbacks.get(channel)?.forEach(cb => cb(scopes))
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

function getSource(): WebSocket {
  if (source && source.readyState < WebSocket.CLOSING) return source

  closeSource()

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = new WebSocket(`${protocol}//${window.location.host}/ws/notifications`)
  source = ws

  const fail = () => {
    if (source !== ws) return
    askedAt = null
    doubtConnection()
    closeSource()
    scheduleReconnect()
  }
  const watch = (limitMs: number) => {
    clearTimeout(watchdog)
    watchdog = setTimeout(fail, limitMs)
  }
  watch(OPEN_LIMIT_MS)

  ws.addEventListener('open', () => {
    watch(SILENT_LIMIT_MS)
    backoffMs = 1000
    // A hook that mounts later does not get the events from before.
    window.__ahead = {}
    if (askedAt !== 0) resendUnanswered()
    const missedMs = askedAt === null ? Infinity : performance.now() - askedAt
    if (missedMs < MISSED_LIMIT_MS) ws.send(JSON.stringify({ missedMs }))
    else refreshAll()
    sentShown = '[]'
    sendShown()
  })

  ws.addEventListener('message', ({ data: message }: MessageEvent<string>) => {
    if (source !== ws) return
    const { event, data } = JSON.parse(message) as { event: string; data: string }
    if (event === 'heartbeat') watch(SILENT_LIMIT_MS)
    else if (event === 'refresh') debouncedFireChannel(data)
    else if (event === 'refresh:scoped') {
      const { channel, scopes } = JSON.parse(data) as { channel: string; scopes: SignalScope[] }
      debouncedFireChannel(channel, scopes)
    } else {
      // At once and also in a hidden document: a tab in the background fires OS notifications from
      // `attention`.
      listeners.get(event)?.forEach(fn => fn(new MessageEvent(event, { data })))
    }
  })
  ws.addEventListener('close', fail) // It follows each error.

  return ws
}

/** The missed events do not repeat a read that failed: the next socket that opens refreshes all. */
export function readFailed(): void {
  askedAt = null
}

function refreshAll(): void {
  for (const cbs of refreshCallbacks.values()) {
    for (const cb of cbs) cb()
  }
}

/** The data does not wait for the socket, which needs 3 round trips to open. */
function reconnectNow(): void {
  if (!(source || reconnectTimer)) return
  closeSource()
  askedAt = performance.now() - TRAVEL_MS
  doubtConnection()
  refreshAll()
  getSource()
}

// After sleep, a screen lock or a change of the network, a stream can be dead with no error. The
// unit tests import this module without a document.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnectNow() })
  window.addEventListener('online', reconnectNow)
}

export function addSSEListener(event: string, fn: SSEListener): () => void {
  getSource()
  let set = listeners.get(event)
  if (!set) { set = new Set(); listeners.set(event, set) }
  set.add(fn)
  return () => { set!.delete(fn) }
}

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
  }, [channel])

  const { project, worktree } = scope ?? {}
  useEffect(() => (project && worktree ? show(project, worktree) : undefined), [project, worktree])
}

/** Changes at each signal of the channel, also when what it is about reads as before. */
export function useSignalCount(channel: string, scope?: RefreshScope): number {
  const [count, setCount] = useState(0)
  useSSERefresh(channel, () => setCount(n => n + 1), scope)
  return count
}
