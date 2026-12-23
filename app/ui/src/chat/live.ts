// What the agent does right now. It comes with each read of the chat but is no part of the
// transcript: it settles nothing, and a switch of the session starts without it.
// -> See: doc/main/app/ui/chat-view.md
import type { ChatPage } from './transcript'

export interface RunningTool {
  id: string
  tool: string
  /** The command, file, pattern or query; empty when the call has none. */
  detail: string
  startedAt: string
}

/** The open turn; null when the session has none. */
export interface LiveTurn {
  turn: string
  startedAt: string
  /** Oldest first. */
  tools: RunningTool[]
}

const NONE: RunningTool[] = []

/** The calls that run. A result in the log ends a call too: no hook follows one that was
 *  declined. A log with no result says nothing, because some calls never get one. */
export function runningTools(live: LiveTurn | null, page: ChatPage | null): RunningTool[] {
  if (!live || live.tools.length === 0) return NONE
  const ended = new Set(page?.items.flatMap(item => (item.kind === 'tool_result' ? [item.callId] : [])))
  const running = live.tools.filter(tool => !ended.has(tool.id))
  return running.length > 0 ? running : NONE
}

/** "0:07", "1:23", "1:02:03". */
export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, pad(seconds % 60)]
  return h > 0 ? `${h}:${pad(m)}:${s}` : `${m}:${s}`
}
