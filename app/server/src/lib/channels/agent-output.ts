import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { YACO_PATH, YACO_AGENT_COMMAND_TIMEOUT_MS } from '../constants'
import { withKeyedLock } from '../keyed-lock'
import { runYacoJson } from '../yaco-cli'
import type { AgentSession } from '../agent'

export interface PendingTurn {
  handle: string
  cursor: string
  offset: number
}

export type AgentEvent =
  | { kind: 'interim', text: string }
  | { kind: 'question', text: string }
  | { kind: 'final', text: string }
  | { kind: 'timeout' }

export interface StreamOptions {
  timeoutMs?: number
  /** Runs before the 'question' event: it sends Escape, or the open dialog blocks the agent. */
  onAskUserQuestion?: () => Promise<void>
}

export type FollowFrame =
  | { type: 'event', event: { kind: 'interim' | 'question' | 'final', text: string }, nextOffset: number }
  | { type: 'end', reason: string, nextOffset: number }

export interface FollowStream {
  frames: AsyncIterable<FollowFrame>
  close(): void
}

export interface FollowDeps {
  resolveCursor(handle: string): Promise<{ token: string, offset: number } | null>
  openFollow(handle: string, cursor: string, offset: number): FollowStream
}

const DEFAULT_TIMEOUT_MS = 120_000
const TIMEOUT = Symbol('timeout')
const DIALOG_CANCELLED_NOTE = 'Dialog auto-cancelled — just reply with your answer.'

/** A queued turn of the same session starts here, so that it does not repeat the reply before it. */
const lastConsumed = new Map<string, { cursor: string; offset: number }>()

const activeFollowers = new Map<string, Set<FollowStream>>()

function registerFollower(handle: string, stream: FollowStream): void {
  const set = activeFollowers.get(handle) ?? new Set<FollowStream>()
  set.add(stream)
  activeFollowers.set(handle, set)
}

function unregisterFollower(handle: string, stream: FollowStream): void {
  const set = activeFollowers.get(handle)
  if (!set) return
  set.delete(stream)
  if (set.size === 0) activeFollowers.delete(handle)
}

export function cancelAgentOutput(handle: string): void {
  lastConsumed.delete(handle)
  const set = activeFollowers.get(handle)
  if (!set) return
  for (const stream of set) stream.close()
  activeFollowers.delete(handle)
}

/** Shared by all routers: a session that two channels use must have one follower only. */
export function queueHandleStream(handle: string, fn: () => Promise<void>): void {
  withKeyedLock(`reply stream ${handle}`, fn).catch(err => {
    console.error('[agent-output] reply stream error:', err)
  })
}

async function resolveCursorViaCli(handle: string): Promise<{ token: string, offset: number } | null> {
  const data = await runYacoJson(['agent', 'output-cursor', handle, '--json'], YACO_AGENT_COMMAND_TIMEOUT_MS)
    .catch(() => null) as { token?: unknown, offset?: unknown } | null
  return typeof data?.token === 'string' && typeof data.offset === 'number' ? { token: data.token, offset: data.offset } : null
}

export function spawnFollow(
  handle: string,
  cursor: string,
  offset: number,
  exe: string = YACO_PATH,
): FollowStream {
  const child = spawn(
    exe,
    ['agent', 'output-follow', handle, '--cursor', cursor, '--offset', String(offset), '--json'],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )

  // After a failed spawn, stdout can stay open. Only rl.close() ends the loop below then.
  const rl = child.stdout ? createInterface({ input: child.stdout }) : null

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    rl?.close()
    child.stdout?.destroy()
    if (child.exitCode === null && !child.killed) {
      try { child.kill('SIGTERM') } catch { /* already gone */ }
    }
  }

  // Without a listener, a failed spawn crashes the server.
  child.on('error', (err) => {
    console.error('[agent-output] output-follow spawn error:', err)
    close()
  })

  async function* frames(): AsyncGenerator<FollowFrame> {
    if (!rl) return
    try {
      for await (const line of rl) {
        const trimmed = line.trim()
        if (!trimmed) continue
        let frame: FollowFrame
        try { frame = JSON.parse(trimmed) as FollowFrame } catch { continue }
        yield frame
      }
    } catch (e) {
      console.error('[agent-output] output-follow read error:', e)
    }
  }

  return { frames: frames(), close }
}

const defaultFollowDeps: FollowDeps = {
  resolveCursor: resolveCursorViaCli,
  openFollow: spawnFollow,
}

/** Call it before the send: the position must be older than the reply. */
export async function startTurn(
  session: AgentSession,
  deps: Pick<FollowDeps, 'resolveCursor'> = defaultFollowDeps,
): Promise<PendingTurn | null> {
  const cursor = await deps.resolveCursor(session.name)
  if (!cursor) return null
  return { handle: session.name, cursor: cursor.token, offset: cursor.offset }
}

export async function* streamAgentReply(
  turn: PendingTurn,
  opts: StreamOptions = {},
  deps: Pick<FollowDeps, 'openFollow'> = defaultFollowDeps,
): AsyncGenerator<AgentEvent> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS

  // Never from the end of the file: a fast reply is there already. An offset counts only in its own
  // log: a Codex rewind moves the session to a new file.
  const consumed = lastConsumed.get(turn.handle)
  const offset = consumed?.cursor === turn.cursor ? Math.max(turn.offset, consumed.offset) : turn.offset

  const stream = deps.openFollow(turn.handle, turn.cursor, offset)
  registerFollower(turn.handle, stream)
  const iterator = stream.frames[Symbol.asyncIterator]()

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeoutMs)
  })

  try {
    while (true) {
      const next = await Promise.race([iterator.next(), timeout])
      if (next === TIMEOUT) { yield { kind: 'timeout' }; return }
      if (next.done) return
      const frame = next.value
      lastConsumed.set(turn.handle, { cursor: turn.cursor, offset: frame.nextOffset })
      if (frame.type === 'end') return

      const ev = frame.event
      if (ev.kind === 'question') {
        if (opts.onAskUserQuestion) {
          try { await opts.onAskUserQuestion() }
          catch (e) { console.error('[agent-output] onAskUserQuestion failed:', e) }
        }
        yield { kind: 'question', text: `${ev.text}\n\n${DIALOG_CANCELLED_NOTE}` }
        continue
      }

      yield { kind: ev.kind, text: ev.text }
      if (ev.kind === 'final') return
    }
  } finally {
    if (timer) clearTimeout(timer)
    unregisterFollower(turn.handle, stream)
    stream.close()
  }
}
