// No part of the transcript: it settles nothing. -> See: doc/main/app/ui/chat-view.md
import type { ChatPage } from './transcript'

export interface RunningTool {
  id: string
  tool: string
  detail: string
  startedAt: string
}

export interface LiveText {
  id: string
  startedAt: string
  text: string
  final: boolean
}

export interface LiveTurn {
  turn: string
  startedAt: string
  tools: RunningTool[]
  /** Absent when no hook tells it. */
  text?: LiveText
}

const NONE: RunningTool[] = []

/** No hook tells of an interrupt, so the turn stays open in the data until the next prompt; the
 * log says it. */
export function openTurn(live: LiveTurn | null, page: ChatPage | null): LiveTurn | null {
  const interrupt = page?.items.findLast(item => item.kind === 'interrupted')
  return live && interrupt?.ts && Date.parse(interrupt.ts) >= Date.parse(live.startedAt) ? null : live
}

/** `page` reaches back to the start of the call, so it has the result if there is one. */
const reaches = (page: ChatPage, tool: RunningTool): boolean => {
  const oldest = page.items.find(item => item.ts !== null)?.ts
  return page.start === 0 || (!!oldest && Date.parse(oldest) <= Date.parse(tool.startedAt))
}

export const needsOlder = (live: LiveTurn | null, page: ChatPage): boolean =>
  live !== null && live.tools.some(tool => !reaches(page, tool))

/** A result in the log ends a call too: no hook follows one that was declined. A log with no
 * result says nothing, because some calls never get one. */
export function runningTools(turn: LiveTurn | null, page: ChatPage | null): RunningTool[] {
  if (!turn || !page || turn.tools.length === 0) return NONE
  const ended = new Set(page.items.flatMap(item => (item.kind === 'tool_result' ? [item.callId] : [])))
  const running = turn.tools.filter(tool => !ended.has(tool.id) && reaches(page, tool))
  return running.length > 0 ? running : NONE
}

export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, pad(seconds % 60)]
  return h > 0 ? `${h}:${pad(m)}:${s}` : `${m}:${s}`
}
