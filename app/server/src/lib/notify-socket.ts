import type { WebSocket } from 'ws'
import { addSSEClient, boundedWriter, removeSSEClient, sendMissed } from './notify'
import { SSE_HEARTBEAT_MS } from './constants'
import { openShownWorktrees } from './open-worktree'
import { showWorktrees } from './project-watcher'

type PageMessage = { missedMs: number } | { shown: { project: string; worktree: string }[] }

function parseMessage(message: string): PageMessage | null {
  try {
    const { missedMs, shown } = JSON.parse(message) as { missedMs?: unknown; shown?: unknown }
    if (typeof missedMs === 'number') return { missedMs }
    if (!Array.isArray(shown) || shown.some(s => typeof s?.project !== 'string' || typeof s.worktree !== 'string')) return null
    return { shown: shown.map(({ project, worktree }) => ({ project, worktree })) }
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
    showWorktrees(writer, [])
  })
  ws.on('message', (raw) => {
    const message = parseMessage(String(raw))
    if (message === null) console.warn('[ws] notifications: unknown message')
    else if ('missedMs' in message) sendMissed(writer, message.missedMs)
    else openShownWorktrees(writer, message.shown).catch(err => console.warn('[ws] notifications: shown worktrees:', err))
  })
  addSSEClient(writer, true)
}
