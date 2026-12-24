/** Not in `lock.ts`, which must not be exported: the spawn timeouts of `app/server` are above
 * this, so that the CLI can answer LOCK first. */
export const DEFAULT_TASK_LOCK_TIMEOUT_MS = 10_000;

export const STATES = ["ready", "running", "done", "blocked", "cancelled"] as const;
export type State = (typeof STATES)[number];
export const TERMINAL: ReadonlySet<State> = new Set(["done", "cancelled"]);

export const WORKSETS = ["active", "backlog", "archive"] as const;
export type Workset = (typeof WORKSETS)[number];
export const DEFAULT_WORKSET: Workset = "active";

export const PRIORITIES = ["critical", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const ESTIMATES = ["xs", "s", "m", "l", "xl"] as const;
export type Estimate = (typeof ESTIMATES)[number];

export const BLOCK_REASONS = [
  "verification-failed",
  "human-review",
  "external",
  "dependency",
  "merge-conflict",
] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** As the handles of the agent core; a copy, so that this module has no imports. */
export const AGENT_HANDLE_RE = /^[a-zA-Z0-9_-]+$/;

/** Other fields can be there too. */
export interface Task {
  parent: string | null;
  depends: string[];
  state: State;
  workset?: Workset;
  title?: string;
  description?: string;
  acceptCriteria?: string | string[];
  resources?: string | string[];
  scope?: string[];
  requireHumanReview?: boolean;
  priority?: Priority;
  agents?: string[];
  tags?: string[];
  estimate?: Estimate;
  blockReason?: BlockReason;
  worktree?: string;
  created?: string;
  updated?: string;
  /** Each change of the state sets it, also in a parent. The app makes the id of a notification
   * from it. */
  stateEnteredAt?: string;
  [extra: string]: unknown;
}

export type TaskGraph = Record<string, Task>;

export function isState(value: unknown): value is State {
  return typeof value === "string" && (STATES as readonly string[]).includes(value);
}

export function isWorkset(value: unknown): value is Workset {
  return typeof value === "string" && (WORKSETS as readonly string[]).includes(value);
}
