import { spawnSync } from 'node:child_process'
import { SYNC_COMMAND_LIMIT } from '../constants'
import { agentTarget } from '../session-state'

/** Send a single Escape keystroke to an agent tmux session. Used to cancel
 *  Claude's AskUserQuestion TUI dialog so the agent unblocks and can react
 *  to a normal next-turn message. Single Esc only — double-Esc opens
 *  Claude's message-backtrack dialog. */
export async function sendEscape(handle: string): Promise<void> {
  spawnSync('tmux', ['send-keys', '-t', await agentTarget(handle), 'Escape'], { ...SYNC_COMMAND_LIMIT, stdio: 'ignore' })
}
