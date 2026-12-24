import { spawnSync } from 'node:child_process'
import { SYNC_COMMAND_LIMIT } from '../constants'
import { agentTarget } from '../session-state'

/** It cancels the AskUserQuestion dialog of Claude. One Escape only: two open its backtrack
 * dialog. */
export async function sendEscape(handle: string): Promise<void> {
  spawnSync('tmux', ['send-keys', '-t', await agentTarget(handle), 'Escape'], { ...SYNC_COMMAND_LIMIT, stdio: 'ignore' })
}
