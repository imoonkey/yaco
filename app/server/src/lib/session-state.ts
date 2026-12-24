/** One agent session's state file, for a caller that already has the handle. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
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
