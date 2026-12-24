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

function send(event: string, data: string, only?: { scoped: boolean }): void {
  for (const [writer, scoped] of sseClients) {
    if (only && only.scoped !== scoped) continue
    try { writer(event, data) } catch (e) { console.warn(`[notify] SSE client ${event} failed, removing:`, e); sseClients.delete(writer) }
  }
}

export function broadcastChange(channel: ChangeChannel): void {
  send(channel, '')
}

let lastAttention = ''

/** The live part, and a push also for a change of the first Recent page, so that an open bell
 * reads it again. None when nothing changed since the last one, unless a client joined. */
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

export function addSSEClient(writer: SSEWriter, scoped = false): void {
  sseClients.set(writer, scoped)
  lastAttention = ''
}

export function removeSSEClient(writer: SSEWriter): void {
  sseClients.delete(writer)
}
