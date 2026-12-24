import { lsof } from './run'

/** macOS has 511 PTYs. The limits are near that, because a wrong refusal hits every tab and a
 * failed spawn only one. LOW_WATER must be above the usual number of open PTYs (~400), or the
 * refusals never end. */
export const PTY_SOFT_LIMIT = 470
export const PTY_HARD_LIMIT = 495
export const PTY_LOW_WATER = 450
export const PTY_SWEEP_INTERVAL_MS = 60_000

export class PtyCapacityError extends Error {
  constructor(message = 'pty_capacity') {
    super(message)
    this.name = 'PtyCapacityError'
  }
}

type PressureState = 'healthy' | 'degraded' | 'draining'

let state: PressureState = 'healthy'
let cleanSweeps = 0
let samplerFailed = false

export function assertCanSpawn(): void {
  if (state !== 'healthy') throw new PtyCapacityError()
}

async function countOwnedPtyFds(): Promise<number | null> {
  const { status, stdout } = await lsof(['-p', String(process.pid), '-F', 'tn'])
  if (status !== 0) return null
  return stdout.split('\n').filter(line => line.startsWith('n') && /\/dev\/(ptmx|ttys)/.test(line)).length
}

interface SweepInput {
  sampler?: () => Promise<number | null>
  onDrain?: () => void
}

/** The state stays when the sampler gives null. */
export async function sweep(input: SweepInput): Promise<PressureState> {
  const actual = await (input.sampler ?? countOwnedPtyFds)()
  if (actual == null) {
    if (!samplerFailed) console.warn('[pty] sweep: sampler failed, keeping previous state until it works again')
    samplerFailed = true
    return state
  }
  samplerFailed = false
  const prev = state

  if (actual >= PTY_HARD_LIMIT) {
    state = 'draining'
    cleanSweeps = 0
    input.onDrain?.()
  } else if (actual >= PTY_SOFT_LIMIT) {
    state = 'degraded'
    cleanSweeps = 0
  } else if (state !== 'healthy') {
    if (actual < PTY_LOW_WATER) {
      cleanSweeps += 1
      if (cleanSweeps >= 2) {
        state = 'healthy'
        cleanSweeps = 0
      } else if (state === 'draining') {
        state = 'degraded'
      }
    } else {
      state = 'degraded'
      cleanSweeps = 0
    }
  }

  if (state !== prev) {
    console.log(`[pty] pressure ${prev} -> ${state} (actual=${actual})`)
  } else if (actual >= PTY_LOW_WATER) {
    // So that a leak shows before the refusals start.
    console.log(`[pty] sample actual=${actual} state=${state}`)
  }
  return state
}

export function __resetForTests(): void {
  state = 'healthy'
  cleanSweeps = 0
  samplerFailed = false
}
