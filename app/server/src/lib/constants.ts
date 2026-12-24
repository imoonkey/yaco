import { statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, isAbsolute, join } from 'path'
import { sessionsDir } from 'yaco-cli/core/paths'
import { DEFAULT_TASK_LOCK_TIMEOUT_MS } from 'yaco-cli/core/task'

function userHome(): string {
  return process.env.HOME || homedir()
}

/** `path` with a leading `~` as the home directory. */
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

/** Resolved path to the yaco binary (startup-time resolution): the YACO_PATH env
 *  var, then the yaco that a shell runs, then the default directory of
 *  tools/install.sh, which the PATH of a service does not always have. npm puts the
 *  node_modules/.bin of each workspace on PATH; the yaco there is a checkout. */
export const YACO_PATH = (() => {
  if (process.env.YACO_PATH) return process.env.YACO_PATH
  const dirs = [
    process.env.YACO_BIN_DIR ?? '',
    ...(process.env.PATH ?? '').split(delimiter).filter((dir) => !dir.endsWith(join('node_modules', '.bin'))),
    join(userHome(), '.local', 'bin'),
  ]
  return dirs.filter(isAbsolute).map((dir) => join(dir, 'yaco')).find(isExecutableFile) ?? 'yaco'
})()

/** Global yaco agent session state directory.
 *  Resolves to `${YACO_HOME:-~/.yaco}/sessions` via the shared YACO resolver
 *  (see `yaco-cli/core/paths#sessionsDir`). The agent runtime owns writes;
 *  the YACO server reads + watches this directory. The agent CLI's
 *  YACO_AGENT_SESSIONS_DIR override is intentionally NOT honored here —
 *  YACO should observe the same root the agent is publishing to under
 *  default operation. */
export const AGENT_SESSIONS_DIR = sessionsDir()

/** Git max buffer for ls-files commands (50 MB) */
export const GIT_MAX_BUFFER = 50 * 1024 * 1024

/** Maximum file size for content endpoint (1 MB) */
export const FILE_SIZE_LIMIT = 1_000_000

/** Maximum file size for raw binary endpoint (20 MB) */
export const RAW_FILE_SIZE_LIMIT = 20_000_000

/** Timeout for `yaco agent kill/rename/capture/messages` commands (ms) */
export const YACO_AGENT_COMMAND_TIMEOUT_MS = 5_000

/** Timeout for `yaco agent account save|use` (ms): they wait up to 20 s for a quota
 *  read that has the profile. */
export const YACO_ACCOUNT_CHANGE_TIMEOUT_MS = 30_000

/** Timeout for `yaco agent send` (ms). It pastes line by line, with two tmux
 *  calls for each, and a kill in between leaves half a message in the input. */
export const YACO_AGENT_SEND_TIMEOUT_MS = 30_000

/** More for each image: the CLI waits up to 20 s for the agent to take one. */
export const YACO_AGENT_SEND_IMAGE_TIMEOUT_MS = 21_000

/** Images that a chat message attaches: the size of one, how many, and how long one is
 *  kept. */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024
export const UPLOAD_MAX_PER_MESSAGE = 5
export const UPLOAD_TTL_MS = 24 * 60 * 60_000
export const UPLOAD_SWEEP_INTERVAL_MS = 60 * 60_000

/** The longest read is that of a saved Claude account: 20 s for its lock, 90 s for the
 *  token refresh and 15 s for the quota. */
export const YACO_AGENT_USAGE_TIMEOUT_MS = 135_000

/** Timeout for `yaco agent status --json` backfill (ms) */
export const YACO_AGENT_STATUS_TIMEOUT_MS = 10_000

/** Timeout for `yaco task <subcommand>` commands (ms).
 *  Must strictly EXCEED the CLI's task-lock timeout so that, under
 *  contention, the CLI emits its structured LOCK envelope before this
 *  server-side timer kills the child — otherwise we'd swallow LOCK
 *  into a generic 500. +5_000ms headroom covers fork/parse overhead. */
export const YACO_TASK_COMMAND_TIMEOUT_MS = DEFAULT_TASK_LOCK_TIMEOUT_MS + 5_000

/** Timeout for a `yaco task set` that asks for `done` (ms). It runs the exit gate of the
 *  project, which can take minutes. A browser gives a request up after 300 s. */
export const YACO_TASK_DONE_TIMEOUT_MS = 290_000

/** Timeout for git status/diff commands (ms) */
export const GIT_COMMAND_TIMEOUT_MS = 5_000

/** SSE heartbeat interval (ms) */
export const SSE_HEARTBEAT_MS = 30_000

/** Sentinel value for sessions that haven't received a first prompt */
export const PENDING_SESSION_ID = 'pending:awaiting-first-prompt'

/** Voice upload size limit (20 MB) */
export const VOICE_MAX_UPLOAD_BYTES = 20_000_000

/** Max transcript length (chars) accepted by POST /api/voice/format.
 *  Caps formatter input before any model call; ~8k chars stays within the
 *  formatter's 2048-token output budget. */
export const VOICE_MAX_TRANSCRIPT_CHARS = 8_000

/** Max text (chars) accepted by POST /api/voice/speak, and the cap re-applied to
 *  the spoken paraphrase before synthesis. Must exceed the carried notice
 *  (NOTICE_MAX, ~2000) plus the state label, since the read-back now paraphrases
 *  the full final message rather than a 200-char teaser. */
export const VOICE_MAX_SPEAK_CHARS = 2400

/** Max files for non-git search-index walk */
export const SEARCH_INDEX_BUDGET = 100_000

/** Default terminal dimensions */
export const DEFAULT_TERMINAL_COLS = 80
export const DEFAULT_TERMINAL_ROWS = 24

/** Max terminal dimensions */
export const MAX_TERMINAL_COLS = 500
export const MAX_TERMINAL_ROWS = 200

/** WebSocket ping interval for dead connection detection (ms) */
export const WS_PING_INTERVAL_MS = 30_000

/** Environment of each git command that only reads. Without it `git status` and
 *  `git diff` take `index.lock` to refresh the index, and a commit that runs at
 *  the same time in that checkout fails. `git diff` obeys only the config.
 *
 *  A folder of files in the layout of a git directory is no repository: git would obey
 *  the config in it, which can name a program, and a clone can bring such a folder. */
export function gitReadEnv(): NodeJS.ProcessEnv {
  const n = Number(process.env.GIT_CONFIG_COUNT ?? 0)
  return {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_COUNT: String(n + 2),
    [`GIT_CONFIG_KEY_${n}`]: 'diff.autoRefreshIndex',
    [`GIT_CONFIG_VALUE_${n}`]: 'false',
    [`GIT_CONFIG_KEY_${n + 1}`]: 'safe.bareRepository',
    [`GIT_CONFIG_VALUE_${n + 1}`]: 'explicit',
  }
}
