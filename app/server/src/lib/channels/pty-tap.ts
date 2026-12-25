import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paneTarget } from 'yaco-cli/core/agent/tmux-escape'
import { SYNC_COMMAND_LIMIT } from '../constants'
import { agentTarget } from '../session-state'

export function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[()][AB012]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[=>]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
}

const RING_MAX_BYTES = 1_000_000
const FIFO_PREFIX = 'wf-wechat-tap-'

interface TapState {
  handle: string
  target: string
  fifoPath: string
  reader: ChildProcess
  buffer: Buffer
  totalWritten: number
  refCount: number
  /** The session ended. Its output can still be read. */
  ended: boolean
}

const taps = new Map<string, TapState>()

function fifoPathFor(handle: string): string {
  return join(tmpdir(), `${FIFO_PREFIX}${handle}.fifo`)
}

/** A server that crashed left its fifos, and tmux can still write to them. */
export function sweepStaleTaps(): void {
  let entries: string[] = []
  try { entries = readdirSync(tmpdir()) } catch { return }
  for (const name of entries) {
    if (!name.startsWith(FIFO_PREFIX) || !name.endsWith('.fifo')) continue
    const handle = name.slice(FIFO_PREFIX.length, -'.fifo'.length)
    if (hasTap(handle)) continue
    const path = join(tmpdir(), name)
    try {
      const stat = statSync(path)
      if (!stat.isFIFO()) continue
    } catch { continue }
    try { spawnSync('tmux', ['pipe-pane', '-t', paneTarget(handle)], { ...SYNC_COMMAND_LIMIT, stdio: 'ignore' }) } catch { /* noop */ }
    try { unlinkSync(path) } catch { /* noop */ }
  }
}

/** Each call needs one `releaseTap`. The error has a `cause` when tmux did not answer: it says
 * nothing about the session. */
export async function acquireTap(handle: string): Promise<void> {
  // The only await: from here to `taps.set`, a second acquire must not come in between.
  const target = await agentTarget(handle)
  const existing = taps.get(handle)
  if (existing && !existing.ended) {
    existing.refCount += 1
    return
  }

  const fifoPath = fifoPathFor(handle)
  if (existsSync(fifoPath)) {
    try { unlinkSync(fifoPath) } catch { /* noop */ }
  }

  const mk = spawnSync('mkfifo', ['-m', '600', fifoPath], SYNC_COMMAND_LIMIT)
  if (mk.status !== 0) {
    throw new Error(`mkfifo failed for ${fifoPath}: ${mk.stderr?.toString() ?? ''}`)
  }

  spawnSync('tmux', ['pipe-pane', '-t', target], { ...SYNC_COMMAND_LIMIT, stdio: 'ignore' })
  // tmux returns at once, and its `cat` waits for the reader below. tmux gives the last argument to
  // /bin/sh, so quote the path. The command can also run after the limit, when the fifo is gone.
  const quotedFifo = `'${fifoPath.replace(/'/g, `'\\''`)}'`
  const pp = spawnSync('tmux', ['pipe-pane', '-O', '-t', target, `[ -p ${quotedFifo} ] && cat > ${quotedFifo}`], SYNC_COMMAND_LIMIT)
  if (pp.status !== 0) {
    try { unlinkSync(fifoPath) } catch { /* noop */ }
    throw new Error(`tmux pipe-pane failed for ${handle}: ${pp.stderr?.toString() ?? ''}`, { cause: pp.error })
  }

  // The end of this process also ends the writer of tmux, by EPIPE.
  const reader = spawn('cat', [fifoPath], { stdio: ['ignore', 'pipe', 'ignore'] })

  const state: TapState = {
    handle,
    target,
    fifoPath,
    reader,
    buffer: Buffer.alloc(0),
    totalWritten: 0,
    refCount: 1,
    ended: false,
  }

  reader.stdout!.on('data', (chunk: Buffer) => {
    state.totalWritten += chunk.length
    if (state.buffer.length + chunk.length <= RING_MAX_BYTES) {
      state.buffer = Buffer.concat([state.buffer, chunk])
    } else {
      const combined = Buffer.concat([state.buffer, chunk])
      state.buffer = combined.subarray(combined.length - RING_MAX_BYTES)
    }
  })
  reader.on('close', () => { state.ended = true })
  reader.on('error', (err) => {
    console.error(`[wechat-tap] reader error for ${handle}:`, err)
  })

  taps.set(handle, state)
}

export async function releaseTap(handle: string): Promise<void> {
  const state = taps.get(handle)
  if (!state) return
  state.refCount -= 1
  if (state.refCount > 0) return
  await teardown(state)
}

async function teardown(state: TapState): Promise<void> {
  taps.delete(state.handle)
  spawnSync('tmux', ['pipe-pane', '-t', state.target], { ...SYNC_COMMAND_LIMIT, stdio: 'ignore' })
  if (!state.reader.killed) {
    state.reader.kill()
    await new Promise(r => setTimeout(r, 50))
  }
  try { unlinkSync(state.fifoPath) } catch { /* noop */ }
}

export function recordOffset(handle: string): number {
  const state = taps.get(handle)
  if (!state) throw new Error(`no tap for ${handle}`)
  return state.totalWritten
}

export interface SliceResult {
  text: string
  truncated: boolean
}

export function sliceFromOffset(handle: string, offset: number): SliceResult {
  const state = taps.get(handle)
  if (!state) throw new Error(`no tap for ${handle}`)
  const bufferStart = state.totalWritten - state.buffer.length
  let from = offset
  let truncated = false
  if (from < bufferStart) {
    truncated = true
    from = bufferStart
  }
  const slice = state.buffer.subarray(from - bufferStart)
  return { text: stripAnsi(slice.toString('utf-8')), truncated }
}

export async function waitForQuiet(
  handle: string,
  opts: { quietMs: number, timeoutMs: number, pollMs?: number },
): Promise<{ quiet: boolean }> {
  const state = taps.get(handle)
  if (!state) throw new Error(`no tap for ${handle}`)

  const pollMs = opts.pollMs ?? 300
  const start = Date.now()
  let lastTotal = state.totalWritten
  let lastChange = Date.now()

  while (Date.now() - start < opts.timeoutMs) {
    await new Promise(r => setTimeout(r, pollMs))
    if (state.totalWritten !== lastTotal) {
      lastTotal = state.totalWritten
      lastChange = Date.now()
      continue
    }
    if (Date.now() - lastChange >= opts.quietMs) return { quiet: true }
  }
  return { quiet: false }
}

export function hasTap(handle: string): boolean {
  return taps.get(handle)?.ended === false
}

export async function shutdownAllTaps(): Promise<void> {
  await Promise.all([...taps.values()].map(s => teardown(s)))
}
