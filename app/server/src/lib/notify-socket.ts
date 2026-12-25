import type { WebSocket } from 'ws'
import { addSSEClient, boundedWriter, removeSSEClient, sendMissed } from './notify'
import { SSE_HEARTBEAT_MS } from './constants'

function parseMissed(message: string): number | null {
  try {
    const { missedMs } = JSON.parse(message) as { missedMs?: unknown }
    return typeof missedMs === 'number' ? missedMs : null
  } catch {
    return null
  }
}

/** A browser opens at most 6 HTTP/1.1 connections to a server for all its pages, and does not
 * count a WebSocket. */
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
  ws.on('message', (message) => {
    const missedMs = parseMissed(String(message))
    if (missedMs === null) console.warn('[ws] notifications: unknown message')
    else sendMissed(writer, missedMs)
  })
  addSSEClient(writer, true)
}
