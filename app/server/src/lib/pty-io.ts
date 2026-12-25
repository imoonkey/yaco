import { writeSync } from 'node:fs'
import type { Socket } from 'node:net'
import type { IPty } from 'node-pty'

export type Pty = Omit<IPty, 'write' | 'resize' | 'kill'>

type PtyInternals = IPty & { readonly fd: number; readonly ptsName: string; readonly _socket: Socket; destroy(): void }

const MAX_WRITE_BYTES = 64 * 1024
const MAX_RETRY_MS = 20
const RELEASE_CHECK_MS = 5
const RELEASE_WAIT_MS = 1000
const READ_MS = 50

const pending = new WeakMap<Pty, Buffer[]>()
const lastTaken = new WeakMap<Pty, number>()

/** After the close, the number of the fd can belong to another file, socket or PTY. */
function isClosed(pty: Pty): boolean {
  return (pty as PtyInternals)._socket.destroyed
}

/** Synchronous and without a block (the fd is O_NONBLOCK): `write` of node-pty uses another
 * thread, which can write after the fd is closed. */
export function writePty(pty: Pty, data: string): void {
  const input = Buffer.from(data)
  if (!input.length) return
  const queue = pending.get(pty)
  if (queue) {
    queue.push(input)
    return
  }
  const started = [input]
  pending.set(pty, started)
  flush(pty, started, 0)
}

function flush(pty: Pty, queue: Buffer[], misses: number): void {
  const written = isClosed(pty) ? null : writeSome((pty as PtyInternals).fd, queue[0])
  if (written === null) {
    pending.delete(pty)
    return
  }
  if (written) lastTaken.set(pty, performance.now())
  queue[0] = queue[0].subarray(written)
  if (!queue[0].length) queue.shift()
  if (!queue.length) pending.delete(pty)
  else if (written) setImmediate(flush, pty, queue, 0)
  else setTimeout(flush, Math.min(misses + 1, MAX_RETRY_MS), pty, queue, misses + 1)
}

function writeSome(fd: number, input: Buffer): number | null {
  try {
    return writeSync(fd, input, 0, Math.min(input.length, MAX_WRITE_BYTES))
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException
    if (code === 'EAGAIN' || code === 'EINTR') return 0
    console.warn('[pty] input dropped:', e)
    return null
  }
}

export function resizePty(pty: Pty, cols: number, rows: number): void {
  if (!isClosed(pty)) (pty as PtyInternals).resize(cols, rows)
}

/** The name of its tmux client. Null after the close, when another terminal can have it. */
export function clientName(pty: Pty): string | null {
  return isClosed(pty) ? null : (pty as PtyInternals).ptsName
}

/** Take the tmux window back from another device. tmux gives it to the client that got this signal
 * last, and the kernel sends none for the same size. */
export function claimWindow(pty: Pty): void {
  if (!isClosed(pty)) (pty as PtyInternals).kill('SIGWINCH')
}

export function releasePty(pty: Pty, deadline = performance.now() + RELEASE_WAIT_MS): void {
  if (isClosed(pty)) return
  const now = performance.now()
  const isUnread = pending.has(pty) || now - (lastTaken.get(pty) ?? -Infinity) < READ_MS
  if (isUnread && now < deadline) {
    setTimeout(releasePty, RELEASE_CHECK_MS, pty, deadline)
    return
  }
  // destroy() sends SIGHUP only after the socket closed, which can be late on macOS.
  const internals = pty as PtyInternals
  internals.kill('SIGHUP')
  internals.destroy()
}
