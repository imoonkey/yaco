import type { WebSocket } from 'ws'
import { addSSEClient, boundedWriter, removeSSEClient } from './notify'
import { SSE_HEARTBEAT_MS } from './constants'

/** Send the events of `/api/notifications/stream?scoped=1` to a page, as `{ event, data }`.
 *  A browser opens at most 6 HTTP/1.1 connections to a server for all its pages, and does
 *  not count a WebSocket. */
export function sendNotifications(ws: WebSocket): void {
  const writer = boundedWriter(
    (event, data) => new Promise(resolve => { ws.send(JSON.stringify({ event, data }), () => resolve()) }),
    () => ws.terminate(),
  )
  const heartbeat = setInterval(() => writer('heartbeat', ''), SSE_HEARTBEAT_MS)
  ws.on('error', err => console.warn('[ws] notifications error:', err)) // `close` follows.
  ws.on('close', () => {
    clearInterval(heartbeat)
    removeSSEClient(writer)
  })
  addSSEClient(writer, true)
}
