import { feedPage } from './attention-feed'
import type { AttentionSnapshot } from './attention-projection'

export type ChangeChannel = 'ui-state:changed'

export type SSEWriter = (event: string, data: string) => void

const sseClients = new Set<SSEWriter>()

function send(event: string, data: string): void {
  for (const writer of sseClients) {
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
 *  path). Parallels `dispatch`'s `notification` push; the `/stream` endpoint
 *  passes any (event, data) through, so no endpoint change is needed. Sends
 *  the live part only: a client reads Recent from the feed route. A change of the first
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

/** Push a lightweight refresh signal to all SSE clients (no osascript) */
export function emitRefresh(channel: string): void {
  send('refresh', channel)
}

export function addSSEClient(writer: SSEWriter): void {
  sseClients.add(writer)
  lastAttention = ''
}

export function removeSSEClient(writer: SSEWriter): void {
  sseClients.delete(writer)
}
