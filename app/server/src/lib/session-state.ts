/** One agent session's state file, for a caller that already has the handle. */

import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { paneTarget } from 'yaco-cli/core/agent/tmux-escape'
import type { AgentSessionState } from './agent'
import { AGENT_SESSIONS_DIR } from './constants'
import { validateSessionName } from './session-names'

/** Mirrors the CLI's own `readState`: a missing or unparseable file is "no such
 *  session", never a thrown error. Throws only for an invalid handle. */
export async function readSessionState(handle: string): Promise<AgentSessionState | null> {
  validateSessionName(handle)
  try {
    const raw = await readFile(join(AGENT_SESSIONS_DIR, `${handle}.json`), 'utf-8')
    return JSON.parse(raw) as AgentSessionState
  } catch {
    return null
  }
}

/** The exact tmux target of the agent. In a tmux session of the user it is one of many panes. */
export async function agentTarget(handle: string): Promise<string> {
  return paneTarget(handle, (await readSessionState(handle))?.pane)
}

/** Longer than the two state locks that a rename can wait for. */
const RENAME_LIMIT_MS = 5_000
/** Enough for a page on screen, which polls each 30 s. An older record can be of an earlier
 *  session with this name. */
const RENAME_RECORD_AGE_MS = 60_000

/** The new name of a session that tmux does not have under `handle`, or null when it ended.
 *  A rename changes tmux first, so a state that is still there can be about to move. */
export async function renamedTo(handle: string): Promise<string | null> {
  const deadline = Date.now() + RENAME_LIMIT_MS
  for (let state = await readSessionState(handle); state; state = await readSessionState(handle)) {
    if (state.status === 'crashed' || Date.now() > deadline) return null
    await sleep(50)
  }
  const record = join(AGENT_SESSIONS_DIR, `.renamed-${handle}`)
  try {
    if (Date.now() - (await stat(record)).mtimeMs > RENAME_RECORD_AGE_MS) return null
    const name = (await readFile(record, 'utf-8')).trim()
    return await readSessionState(name) && name
  } catch {
    return null
  }
}
