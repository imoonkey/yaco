export type SessionStatus = 'starting' | 'processing' | 'idle' | 'blocked' | 'crashed'
export type BlockReason = 'permission' | 'question' | 'trust'
// An open string: a session can have a provider that the UI has no config for.
export type SessionProvider = string

/** Input of a session that starts: it waits, or it goes back to the user because a dialog could read it. */
export type StartInput = 'held' | 'returned'

export interface Project {
  name: string
  path: string
}

export type SpawnedBy = 'user:web' | 'user:terminal' | 'agent' | 'schedule'

export interface PromptQuestion {
  header: string
  question: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

export type PromptPermission =
  | { kind: 'command'; command: string; description?: string; background?: true; timeoutMs?: number }
  | { kind: 'write'; path: string; content: string }
  | { kind: 'edit'; path: string; before: string; after: string }
  | { kind: 'patch'; patch: string; files: string[] }
  /** That of Codex has no path. */
  | { kind: 'plan'; path?: string; plan: string }

export interface ChatPrompt {
  /** Absent when it is not known which prompt the terminal shows. */
  id?: string
  questions?: PromptQuestion[]
  permission?: PromptPermission
  /** Of Codex, to read only. */
  patch?: string
  /** The row of a plan that lets the edits run. `label` is for a phone. */
  otherApproval?: { row: string; label: string }
  cwd?: string
  agentType?: string
  agentId?: string
  answerable: boolean
  reason?: string
  /** Only a scroll in the terminal hides it. */
  isScrolledUp?: true
  note?: string
}

export interface PromptAnswer {
  options: number[]
  text?: string
}

export type PromptReply = { answers: PromptAnswer[] } | { decision: 'allow' | 'deny'; text?: string; row?: string }

export interface AgentSession {
  name: string
  /** The id of the conversation. It can change while the session goes on. */
  sessionId?: string
  /** ISO time of the start. A rename keeps it, so it tells one session from another. */
  createdAt?: string
  provider: string
  status: SessionStatus
  blockReason?: BlockReason
  idleReason?: 'interrupted' | 'limit'
  exitCode?: number
  notice?: string
  /** An open question, which can stand beside the work. */
  question?: { text: string }
  statusEnteredAt?: string
  project: string
  sessionPath?: string
  summary: string
  /** Yaco made the name. */
  isNameMade?: true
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
  account?: string
  plan?: string
  checkedAt: string
  windows: UsageWindow[]
  error?: UsageError
  saveError?: UsageError
}

export interface SavedAccount {
  name: string
  active: boolean
  expired?: boolean
}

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
  /** U: git does not have it. C: a merge or a rebase stopped at it. */
  status: 'M' | 'A' | 'D' | 'U' | 'C'
  /** The old path of a renamed file. */
  from?: string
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
  /** Where the last turn ran. That folder can be gone. */
  cwd: string
  liveSessionName: string | null
}

export interface ModelChoices {
  models: { name: string; detail: string }[]
  efforts: string[]
}

/** A menu of the TUI that Chat does not show. `closes`: Escape closes it. */
export interface OpenMenu {
  closes: boolean
}
