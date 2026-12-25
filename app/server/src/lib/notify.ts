import { feedPage } from './attention-feed'
import type { AttentionSnapshot } from './attention-projection'

export type ChangeChannel = 'ui-state:changed'

export type SSEWriter = (event: string, data: string) => void

/** A client that stops to read, as on a machine that sleeps, can stay connected. Above this
 *  much unsent data its stream ends, and it connects again when it reads again. */
export const MAX_UNSENT_BYTES = 1_000_000
export const EVENT_BYTES = 2_000

export function boundedWriter(write: (event: string, data: string) => Promise<void>, end: () => void): SSEWriter {
  let unsent = 0
  return (event, data) => {
    if (unsent > MAX_UNSENT_BYTES) return end()
    const size = EVENT_BYTES + data.length
    unsent += size
    void write(event, data).finally(() => { unsent -= size })
  }
}

export interface RefreshScope { project: string; worktree?: string }

const sseClients = new Map<SSEWriter, boolean>()

/** A page that connects asks for what it missed, at most this long ago. */
export const REMEMBER_MS = 60_000
/** Each different event one time, the latest last. */
const recent = new Map<string, { event: string; data: string; at: number }>()

function remember(event: string, data: string): void {
  const now = performance.now()
  // Only the last attention snapshot is true.
  const key = event === 'attention' ? event : `${event} ${data}`
  recent.delete(key)
  recent.set(key, { event, data, at: now })
  for (const [old, { at }] of recent) {
    if (at >= now - REMEMBER_MS) break
    recent.delete(old)
  }
}

export function sendMissed(writer: SSEWriter, missedMs: number): void {
  const from = performance.now() - missedMs
  for (const { event, data, at } of recent.values()) if (at >= from) writer(event, data)
}

function send(event: string, data: string, only?: { scoped: boolean }): void {
  if (only?.scoped !== false) remember(event, data)
  for (const [writer, scoped] of sseClients) {
    if (only && only.scoped !== scoped) continue
    try { writer(event, data) } catch (e) { console.warn(`[notify] SSE client ${event} failed, removing:`, e); sseClients.delete(writer) }
  }
}

export function broadcastChange(channel: ChangeChannel): void {
  send(channel, '')
}

let lastAttention = ''

export function broadcastAttention(snapshot: AttentionSnapshot): void {
  const page = JSON.stringify(feedPage(snapshot))
  if (page === lastAttention) return
  lastAttention = page
  send('attention', JSON.stringify(feedPage(snapshot, 0)))
}

export function broadcastChat(handle: string): void {
  send('chat', handle)
}

export function emitRefresh(channel: string, scopes: RefreshScope[] = []): void {
  if (scopes.length === 0) return send('refresh', channel)
  send('refresh', channel, { scoped: false })
  send('refresh:scoped', JSON.stringify({ channel, scopes }), { scoped: true })
}

/** The list of the worktrees and the task badges show the same flags. */
export function emitWorktreeFlags(project: string): void {
  for (const channel of ['worktrees', 'tasks']) emitRefresh(channel, [{ project }])
}

export function addSSEClient(writer: SSEWriter, scoped = false): void {
  sseClients.set(writer, scoped)
  lastAttention = ''
}

export function removeSSEClient(writer: SSEWriter): void {
  sseClients.delete(writer)
}
