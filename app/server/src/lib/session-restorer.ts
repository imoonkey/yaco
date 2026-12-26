import { readdir } from 'fs/promises'
import { join } from 'path'
import { AGENT_SESSIONS_DIR } from './constants'
import { emitRefresh } from './notify'
import { runYacoJson } from './yaco-cli'

/** 80 sessions, one after the other, on a busy machine. */
const TIMEOUT_MS = 60 * 60_000

interface Outcome { handle: string; result: string; reason?: string }

let isRunning = false
let lastLines = ''

/** After a reconcile, which finds what is lost. It never rejects, and a call during a restore does nothing. */
export async function restoreIfLost(): Promise<void> {
  if (process.env.YACO_AGENT_RESTORE !== 'on' || isRunning) return
  isRunning = true
  try {
    const files = await readdir(join(AGENT_SESSIONS_DIR, '.lost')).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    if (!files.some(file => file.endsWith('.json'))) return
    const outcomes = await runYacoJson(['agent', 'restore', '--auto', '--json'], TIMEOUT_MS) as Outcome[]
    const lines = outcomes.map(({ handle, result, reason }) => `[restore] ${handle}: ${result}${reason ? ` (${reason})` : ''}`).join('\n')
    // One that waits says the same at each pass.
    if (lines && lines !== lastLines) console.log(lines)
    lastLines = lines
    emitRefresh('sessions')
  } catch (err) {
    console.error('[restore] failed:', err)
  } finally {
    isRunning = false
  }
}
