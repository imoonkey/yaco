import type { WebSocket } from 'ws'
import type { Pty } from './pty-io'

/** More is old output that a key waits behind. A paused PTY makes tmux skip to the newest screen. */
export const MAX_UNSENT_BYTES = 256 * 1024

type Source = Pick<Pty, 'pause' | 'resume'>
type Sink = Pick<WebSocket, 'bufferedAmount' | 'readyState'> & { send(data: string, sent: () => void): void }

export function outputWriter(pty: Source, ws: Sink, isAttached: () => boolean): (output: string) => void {
  let isPaused = false
  const sent = (): void => {
    if (!isPaused || ws.bufferedAmount > MAX_UNSENT_BYTES / 2 || !isAttached()) return
    isPaused = false
    pty.resume()
  }
  return (output) => {
    if (ws.readyState !== 1) return
    ws.send(output, sent)
    if (isPaused || ws.bufferedAmount <= MAX_UNSENT_BYTES) return
    isPaused = true
    pty.pause()
  }
}
