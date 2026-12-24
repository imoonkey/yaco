import { feedPage } from './attention-feed'
import type { AttentionSnapshot } from './attention-projection'

export type ChangeChannel = 'ui-state:changed'

export type SSEWriter = (event: string, data: string) => void

/** A client that stops to read, as on a machine that sleeps, can stay connected. Above this
 *  much unsent data its stream ends, and it connects again when it reads again. */
export const MAX_UNSENT_BYTES = 1_000_000
/** What an event that waits takes in memory without its data. */
export const EVENT_BYTES = 2_000

/** `write` settles when the event is sent; `end` ends the stream. */
export function boundedWriter(write: (event: string, data: string) => Promise<void>, end: () => void): SSEWriter {
  let unsent = 0
  return (event, data) => {
    if (unsent > MAX_UNSENT_BYTES) return end()
    const size = EVENT_BYTES + data.length
    unsent += size
    void write(event, data).finally(() => { unsent -= size })
  }
}

/** What a refresh signal is about: one checkout of a project, or all of the project
 *  when there is no `worktree`. */
export interface RefreshScope { project: string; worktree?: string }

/** Each client, and whether it reads scoped refresh signals. */
const sseClients = new Map<SSEWriter, boolean>()

function send(event: string, data: string, only?: { scoped: boolean }): void {
  for (const [writer, scoped] of sseClients) {
    if (only && only.scoped !== scoped) continue
    try { writer(event, data) } catch (e) { console.warn(`[notify] SSE client ${event} failed, removing:`, e); sseClients.delete(writer) }
  }
}

/** Broadcast a typed re-fetch signal (no payload) to all SSE clients. */
export function broadcastChange(channel: ChangeChannel): void {
  send(channel, '')
}

let lastAttention = ''

/** Push the projected attention snapshot to all SSE clients (hidden-safe — the
 *  client handles `attention` directly, not via the document-hidden polling
 *  path). Sends the live part only: a client reads Recent from the feed route. A change of the first
 *  Recent page is also a push, so that an open bell reads it again. No push when nothing
 *  changed since the last one, unless a client joined. */
export function broadcastAttention(snapshot: AttentionSnapshot): void {
  const page = JSON.stringify(feedPage(snapshot))
  if (page === lastAttention) return
  lastAttention = page
  send('attention', JSON.stringify(feedPage(snapshot, 0)))
}

/** Tell the chats of `handle` that there is something new to read. No content: the
 *  client reads it from the `/chat` route. */
export function broadcastChat(handle: string): void {
  send('chat', handle)
}

/** Push a lightweight refresh signal to all SSE clients. With `scopes`, a
 *  client that reads them gets `refresh:scoped`; without, the signal is for all projects. */
export function emitRefresh(channel: string, scopes: RefreshScope[] = []): void {
  if (scopes.length === 0) return send('refresh', channel)
  send('refresh', channel, { scoped: false })
  send('refresh:scoped', JSON.stringify({ channel, scopes }), { scoped: true })
}

export function addSSEClient(writer: SSEWriter, scoped = false): void {
  sseClients.set(writer, scoped)
  lastAttention = ''
}

export function removeSSEClient(writer: SSEWriter): void {
  sseClients.delete(writer)
}
