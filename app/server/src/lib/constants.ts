import { statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, isAbsolute, join } from 'path'
import { sessionsDir } from 'yaco-cli/core/paths'
import { DEFAULT_TASK_LOCK_TIMEOUT_MS } from 'yaco-cli/core/task'

function userHome(): string {
  return process.env.HOME || homedir()
}

export function expandHome(path: string): string {
  return path.replace(/^~(?=\/|$)/, () => homedir())
}

function isExecutableFile(path: string): boolean {
  try {
    const st = statSync(path)
    return st.isFile() && (st.mode & 0o111) !== 0
  } catch {
    return false
  }
}

/** The PATH of a service does not always have the default directory of tools/install.sh. npm puts
 * the node_modules/.bin of each workspace on PATH; the yaco there is a checkout. */
export const YACO_PATH = (() => {
  if (process.env.YACO_PATH) return process.env.YACO_PATH
  const dirs = [
    process.env.YACO_BIN_DIR ?? '',
    ...(process.env.PATH ?? '').split(delimiter).filter((dir) => !dir.endsWith(join('node_modules', '.bin'))),
    join(userHome(), '.local', 'bin'),
  ]
  return dirs.filter(isAbsolute).map((dir) => join(dir, 'yaco')).find(isExecutableFile) ?? 'yaco'
})()

export const AGENT_SESSIONS_DIR = sessionsDir()

export const GIT_MAX_BUFFER = 50 * 1024 * 1024

export const FILE_SIZE_LIMIT = 1_000_000

export const RAW_FILE_SIZE_LIMIT = 20_000_000

export const YACO_AGENT_COMMAND_TIMEOUT_MS = 5_000

export const YACO_ACCOUNT_CHANGE_TIMEOUT_MS = 30_000

/** The CLI waits up to 30 s for another sender and then pastes in parts: a kill in between leaves
 * half a message in the input. */
export const YACO_AGENT_SEND_TIMEOUT_MS = 60_000

/** The CLI waits up to 20 s for the agent to take one image. */
export const YACO_AGENT_SEND_IMAGE_TIMEOUT_MS = 21_000

/** For each session a look, an Escape and a message. */
export const YACO_AGENT_CONTINUE_TIMEOUT_MS = 4 * 60_000

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024
export const UPLOAD_MAX_PER_MESSAGE = 5
export const UPLOAD_TTL_MS = 24 * 60 * 60_000
/** The agent reads a file when it needs it, a picture at once. */
export const FILE_TTL_MS = 7 * UPLOAD_TTL_MS
export const UPLOAD_SWEEP_INTERVAL_MS = 60 * 60_000

/** A saved Claude account: 20 s for its lock, 90 s for the token refresh and 15 s for the quota. */
export const YACO_AGENT_USAGE_TIMEOUT_MS = 135_000

export const YACO_AGENT_STATUS_TIMEOUT_MS = 10_000

/** Longer than the lock timeout of the CLI, so that its LOCK error arrives before the kill. */
export const YACO_TASK_COMMAND_TIMEOUT_MS = DEFAULT_TASK_LOCK_TIMEOUT_MS + 5_000

/** It runs the exit gate of the project. A browser gives a request up after 300 s. */
export const YACO_TASK_DONE_TIMEOUT_MS = 290_000

/** It runs the provision script of the project, which can install packages. */
export const YACO_WORKTREE_CREATE_TIMEOUT_MS = 290_000

export const GIT_COMMAND_TIMEOUT_MS = 5_000

export const SEARCH_INDEX_GIT_TIMEOUT_MS = 60_000

export const COMMAND_TIMEOUT_MS = 5_000

/** A session that comes after it would have no shell state. */
export const TMUX_NEW_SESSION_TIMEOUT_MS = 20_000

/** A synchronous command stops the server until it ends. */
export const SYNC_COMMAND_LIMIT = { timeout: 2_000, killSignal: 'SIGKILL' } as const

export const SSE_HEARTBEAT_MS = 30_000

export const PENDING_SESSION_ID = 'pending:awaiting-first-prompt'

export const VOICE_MAX_UPLOAD_BYTES = 20_000_000

export const VOICE_MAX_TRANSCRIPT_CHARS = 8_000

/** More than NOTICE_MAX (2000) and the state label. */
export const VOICE_MAX_SPEAK_CHARS = 2400

export const SEARCH_INDEX_BUDGET = 100_000

export const DEFAULT_TERMINAL_COLS = 80
export const DEFAULT_TERMINAL_ROWS = 24

export const MAX_TERMINAL_COLS = 500
export const MAX_TERMINAL_ROWS = 200

export const WS_PING_INTERVAL_MS = 30_000
