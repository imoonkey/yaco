// Types matching the design doc — shared between UI and API responses

export type SessionStatus = 'starting' | 'processing' | 'idle' | 'blocked' | 'crashed'
export type BlockReason = 'permission' | 'question' | 'trust'
// Provider ids are open strings: live and history sessions may carry providers
// the UI has no config for yet. The startable set comes from lib/providerUi.
export type SessionProvider = string

export interface Project {
  name: string
  path: string
}

export type SpawnedBy = 'user:web' | 'user:terminal' | 'agent'

export interface PromptQuestion {
  header: string
  question: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

/** What a tool call wants to do. */
export type PromptPermission =
  | { kind: 'command'; command: string; description?: string; background?: true; timeoutMs?: number }
  | { kind: 'write'; path: string; content: string }
  | { kind: 'edit'; path: string; before: string; after: string }

/** What a `blocked` agent asks, as `GET /sessions/:handle/prompt` returns it. */
export interface ChatPrompt {
  /** Absent when it is not known which prompt the terminal shows. */
  id?: string
  questions?: PromptQuestion[]
  permission?: PromptPermission
  /** The folder of a permission request. */
  cwd?: string
  /** The kind of the subagent that asks. */
  agentType?: string
  /** Its id; absent when it is not known. */
  agentId?: string
  answerable: boolean
  /** Why it is not answerable. */
  reason?: string
  /** What the user must know before the answer. */
  note?: string
}

/** The answer to one question: options by index, and the text of the user. */
export interface PromptAnswer {
  options: number[]
  text?: string
}

/** To a question, or to a permission request. */
export type PromptReply = { answers: PromptAnswer[] } | { decision: 'allow' | 'deny' }

export interface AgentSession {
  name: string
  /** The id of the conversation. It can change while the session goes on. */
  sessionId?: string
  /** ISO time of the start. A rename keeps it, so it tells one session from another. */
  createdAt?: string
  provider: string
  status: SessionStatus
  // Present only when `status === 'blocked'`; identifies what the session is
  // waiting on so the UI can render the right reason badge.
  blockReason?: BlockReason
  // Present only when `status === 'crashed'`: the agent process exit code.
  exitCode?: number
  // What the session waits on or last said, captured by the CLI for the current
  // status: the permission request, the question, the end of the final message.
  notice?: string
  // ISO time the current status was entered (status-edge generation key).
  statusEnteredAt?: string
  project: string
  // The folder the session runs in.
  sessionPath?: string
  summary: string
  worktree?: string
  // Lineage is best-effort: legacy/state files may omit these. `parentSession`
  // is present only for sessions spawned from inside another agent.
  spawnedBy?: SpawnedBy
  parentSession?: string
  /** A tmux session that yaco did not start: only a terminal. */
  unmanaged?: true
}

export interface UsageWindow {
  window: string
  scope?: string
  percent: number
  resetsAt?: string
}

export interface UsageError {
  code: string
  message: string
}

export interface ProviderUsage {
  provider: string
  /** The saved account the numbers belong to, when one was asked for. */
  account?: string
  plan?: string
  checkedAt: string
  windows: UsageWindow[]
  error?: UsageError
  /** Why the live login could not be saved to its account profile. */
  saveError?: UsageError
}

export interface SavedAccount {
  /** The login's email (its account id when it has none). */
  name: string
  active: boolean
}

/** One provider's saved logins (`yaco agent account list`). */
export interface ProviderAccounts {
  provider: string
  /** null when logged out; `profile` is absent when the live login is not saved. */
  live?: { email?: string, profile?: string } | null
  accounts: SavedAccount[]
  error?: UsageError
}

export interface AccountUseResult {
  provider: string
  active: string
  previous?: string
  changed: boolean
  notice?: string
}

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'dir'
  children?: FileNode[]
  gitignored?: boolean
  colocated?: true
}

export interface GitChange {
  path: string
  status: 'M' | 'A' | 'D' | 'U'
}

export interface HistorySession {
  id: string
  provider: string
  title: string | null
  summary: string
  created: string
  modified: string
  tokens: number | null
  gitBranch: string | null
  liveSessionName: string | null
}
