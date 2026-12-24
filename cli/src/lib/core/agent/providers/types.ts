/** -> See: `doc/main/cli/providers.md` */

import type { MatchMode } from "../../project/match.ts";
import type { BlockReason, SessionState, SpawnedBy } from "../model.ts";
import type { SessionIdResult } from "../session-id.ts";

export interface StartContext {
  handle: string;
  /** After the normalization of a resume. */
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
  /** Send the keys again when the dialog is still there after this time. Absent: only once. */
  retryMs?: number;
  skipWhenPattern?: RegExp;
  guard?: (sessionPath: string, args: readonly string[]) => boolean;
  blockReason?: BlockReason;
}

export interface ProviderCommand {
  /** Flags whose next argument is their value, for a provider with post-start inputs. */
  valueFlags?: readonly string[];
  build(args: string[]): string;
  normalizeResumeArgs(args: string[]): string[];
  /** Adds, removes or keeps the name flag. */
  normalizeStartArgs(ctx: StartContext): string[];
  postStartInputs(ctx: StartContext): readonly string[];
  /** Empty when the TUI cannot rename. */
  renameInputs(newHandle: string): readonly string[];
  startupInterstitials?: readonly StartupInterstitial[];
}

export interface ProviderDetection {
  idlePatterns: readonly RegExp[];
}

/** `broken`: the config is unreadable, or it names an executable that is not there. */
export type HookState =
  | { kind: "installed" }
  | { kind: "missing" }
  | { kind: "broken"; reason: string };

export interface ProviderHooks {
  /** False when the file is not a valid config; it is then left alone. */
  install(): boolean;
  configPath(): string;
  state(): HookState;
}

export interface ProviderTerminal {
  /** Reply to the OSC 10/11 color queries during the start in a detached tmux. */
  respondToColorQuery?: boolean;
}

/** `state-file-only`: trust the id that a hook wrote, and do not scan the storage of the
 * provider. */
export type StartResolution = "poll-provider-storage" | "state-file-only";

export interface SessionIdContext {
  pid: number;
  sessionCreatedMs?: number;
  sessionPath?: string;
}

export interface ProviderSessionId {
  envKeys: readonly string[];
  startResolution: StartResolution;
  resolve(ctx: SessionIdContext): SessionIdResult | null;
}

/** `tokens` is the total of the last turn, null when no usage record can be reached. The history
 * command fills the fields about the live session. */
export interface HistorySession {
  sessionId: string;
  provider: string;
  title: string | null;
  summary: string;
  created: string;
  updatedAt: string;
  tokens: number | null;
  gitBranch: string | null;
  archived?: boolean;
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

/** Only the adapter that made it may read `token`. */
export interface OutputCursor {
  token: string;
  offset: number;
  sourceMtimeMs: number;
}

/** No `timeout`: the app controls the stream. */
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

/** Tool calls are in assistant rows, tool results in user rows. */
export type MessageRole = "user" | "assistant";

export interface ParsedMessage {
  role: MessageRole;
  /** In order and without repeats. A tool call has its name (`tool_use:Bash`), and an unknown
   * kind passes as it is. */
  types: string[];
  text: string;
  ts: string | null;
}

/** `index` is the position in the kept rows, and never changes. */
export interface MessageMeta {
  index: number;
  role: MessageRole;
  types: string[];
  chars: number;
  /** Only with `--ts`. */
  ts?: string;
  /** Only with `--preview`. */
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

/** Its size does not depend on the session. `prompts` are the indices of real user messages, not
 * of tool results. */
export interface MessagesSummary {
  total: number;
  roles: { assistant: number; user: number };
  /** Their role is user. */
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
  /** Null when there is no log yet. */
  resolveLogPath(session: Pick<SessionState, "sessionId" | "sessionPath">): Promise<string | null>;
  /** Null for a line that is no message. Pure: it does not depend on the position. */
  parseLine(line: string): ParsedMessage | null;
}

export interface ProjectMoveInputs {
  oldPath: string;
  newPath: string;
  mode: MatchMode;
  /** For tests, by provider id. */
  providerHomeOverrides?: Record<string, string>;
}

/** `payload` must be serializable, and only the adapter that made it reads it. */
export interface ProviderMovePlan {
  provider: string;
  label: string;
  counts: Record<string, number>;
  payload: unknown;
}

export type ProviderMoveCounts = Record<string, number>;

export interface ProviderMoveCountRow {
  /** The same as in `ProviderMovePlan.counts` and in the JSON field `rewrote`. */
  key: string;
  label: string;
}

export interface ProviderProjectMove {
  /** Always shown, with zero when the move has no hits. */
  countRows: readonly ProviderMoveCountRow[];
  plan(inputs: ProjectMoveInputs): ProviderMovePlan | null;
  apply(plan: ProviderMovePlan): ProviderMoveCounts;
  renderText(plan: ProviderMovePlan): readonly string[];
}

export interface TuiProvider {
  id: string;
  label: string;
  executable: string;
  command: ProviderCommand;
  detection: ProviderDetection;
  sessionId: ProviderSessionId;
  hooks?: ProviderHooks;
  terminal?: ProviderTerminal;
  output?: ProviderOutput;
  projectMove?: ProviderProjectMove;
}
