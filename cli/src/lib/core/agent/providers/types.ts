/** -> See: `doc/main/cli/providers.md` */

import type { MatchMode } from "../../project/match.ts";
import type { BlockReason, SessionState, SpawnedBy } from "../model.ts";

export interface StartContext {
  handle: string;
  args: string[];
  resumeId?: string;
}

/** `skipWhenPattern` is text after the dialog that shows that it is only old scrollback. `guard`
 * is asked after it, and fails closed: on false no key is sent, and the session is blocked with
 * `blockReason` for a person. */
export interface StartupInterstitial {
  pattern: RegExp;
  keys: readonly string[];
  settleMs?: number;
  retryMs?: number;
  skipWhenPattern?: RegExp;
  guard?: (sessionPath: string, args: readonly string[]) => boolean;
  blockReason?: BlockReason;
}

/** The number of values of each flag. */
export type KnownFlags = Readonly<Record<string, 0 | 1>>;

export interface ProviderCommand {
  restorableFlags: KnownFlags;
  /** The mode at the end of its log. */
  loggedPermissionMode?(session: SessionState): Promise<string | null>;
  /** The start flags with the permission that the session had last. Null when that is not known: a
   * start without a permission flag has no limits. */
  flagsForRestore(flags: readonly string[], permissionMode: string | undefined): string[] | null;
  valueFlags?: readonly string[];
  build(args: string[]): string;
  normalizeResumeArgs(args: string[]): string[];
  normalizeStartArgs(ctx: StartContext): string[];
  postStartInputs(ctx: StartContext): readonly string[];
  /** Proof that the provider ran its post-start inputs, and so ended its own startup. Without
   * proof, only a quiet screen tells. */
  ranPostStartInputs?(session: Pick<SessionState, "handle" | "createdAt">): boolean;
  startupInterstitials?: readonly StartupInterstitial[];
}

export type HookState =
  | { kind: "installed" }
  | { kind: "missing" }
  | { kind: "broken"; reason: string };

export interface ProviderHooks {
  install(): boolean;
  configPath(): string;
  state(): HookState;
}

export type StartResolution = "poll-provider-storage" | "state-file-only";

export interface ProviderSessionId {
  envKeys: readonly string[];
  startResolution: StartResolution;
  /** Null without a proof: a wrong id shows, and resumes, the conversation of another session. */
  resolve(pid: number): string | null;
}

export interface HistorySession {
  sessionId: string;
  provider: string;
  title: string | null;
  summary: string;
  created: string;
  updatedAt: string;
  tokens: number | null;
  gitBranch: string | null;
  /** Where the last turn ran. That folder can be gone. */
  cwd: string;
  live?: boolean;
  liveSessionName?: string | null;
  spawnedBy?: SpawnedBy | null;
  parentSession?: string | null;
}

export interface HistoryWindow {
  rows: HistorySession[];
  returned: number;
  truncated: boolean;
  oldestUpdatedAt: string | null;
}

export interface OutputCursor {
  token: string;
  offset: number;
  sourceMtimeMs: number;
}

export type AgentOutputEvent =
  | { kind: "interim"; text: string }
  | { kind: "question"; text: string }
  | { kind: "final"; text: string };

export interface ProviderOutput {
  resolveCursor(session: SessionState): Promise<OutputCursor | null>;
  /** Tells a first prompt (no log yet, so a wait from its start is safe) from a log whose cursor
   * is not known now: a wait from the start would replay the old answer. */
  logExists(session: SessionState): Promise<boolean>;
  /** One event at most: the follower tags it with the offset after its line, so a second event of
   * that line could be lost on a reconnect. */
  classifyLine(line: string): AgentOutputEvent | null;
}

export type MessageRole = "user" | "assistant";

export interface ParsedMessage {
  role: MessageRole;
  types: string[];
  text: string;
  ts: string | null;
}

export interface MessageMeta {
  index: number;
  role: MessageRole;
  types: string[];
  chars: number;
  ts?: string;
  preview?: string;
}

export interface MessageFull {
  index: number;
  role: MessageRole;
  types: string[];
  chars: number;
  ts: string | null;
  text: string;
}

export interface MessagesSummary {
  total: number;
  roles: { assistant: number; user: number };
  toolResults: number;
  kinds: Record<string, number>;
  tools: Record<string, number>;
  empty: number;
  chars: number;
  prompts: number[];
}

/** The rule for the kept lines is frozen, so that a better reconstruction never moves an old
 * index. The registry is in `message-read.ts` and not in `TuiProvider`: `app/server` calls it in
 * process, and may not reach the TUI adapters. */
export interface ProviderMessages {
  resolveLogPath(session: Pick<SessionState, "provider" | "pid" | "sessionId" | "sessionPath">): Promise<string | null>;
  parseLine(line: string): ParsedMessage | null;
}

export interface ProjectMoveInputs {
  oldPath: string;
  newPath: string;
  mode: MatchMode;
  providerHomeOverrides?: Record<string, string>;
}

export interface ProviderMovePlan {
  provider: string;
  counts: Record<string, number>;
  payload: unknown;
}

export type ProviderMoveCounts = Record<string, number>;

export interface ProviderMoveCountRow {
  key: string;
  label: string;
}

export interface ProviderProjectMove {
  countRows: readonly ProviderMoveCountRow[];
  plan(inputs: ProjectMoveInputs): ProviderMovePlan | null;
  /** Handles of sessions that would lose what they write after `apply`. */
  liveWriters?(plan: ProviderMovePlan): string[];
  apply(plan: ProviderMovePlan): ProviderMoveCounts;
  renderText(plan: ProviderMovePlan): readonly string[];
}

export interface TuiProvider {
  id: string;
  label: string;
  executable: string;
  command: ProviderCommand;
  idlePatterns: readonly RegExp[];
  sessionId: ProviderSessionId;
  hooks: ProviderHooks;
  asksForColors?: true;
  output: ProviderOutput;
  projectMove: ProviderProjectMove;
}
