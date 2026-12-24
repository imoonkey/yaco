/** Shared agent-runtime model: types, constants, and name helpers.
 *
 *  Co-locates the small primitives that every other module under
 *  lib/core/agent/ needs (SessionState, PENDING_SESSION_ID, name
 *  validation, ANSI stripping) so callers can import from one place.
 *  Heavier surfaces live in their own files (providers, lifecycle, etc.).
 */
import { CliError, ErrCode } from "../errors.ts";
import { ADJECTIVES, NOUNS } from "./words.ts";

export type SessionStatus = "starting" | "idle" | "processing" | "blocked" | "crashed";

/** Sub-reason for a `blocked` status. Presentation-only tag for the UI badge. */
export type BlockReason = "permission" | "question" | "trust";

/** Why an `idle` status was derived. Interrupt idles are user-initiated and silent. */
export type IdleReason = "interrupted";

/** How a session was spawned. Captured once at start; never mutated after. */
export type SpawnedBy = "user:web" | "user:terminal" | "agent";

export interface SessionState {
  handle: string;
  provider: string;
  sessionPath: string;
  pid: number;
  sessionId: string;
  status: SessionStatus;
  createdAt: string;
  /** ISO time the current status was entered. Stamped on every status
   *  transition; the durable status-edge generation identity is derived from it
   *  (`<kind>:<subjectKey>:<statusEnteredAt>`). Legacy files may omit it. */
  statusEnteredAt?: string;
  /** Agent process exit code. Present iff status === "crashed". */
  exitCode?: number;
  /** Block sub-reason. Only when status === "blocked"; absent there: an unknown startup screen. */
  blockReason?: BlockReason;
  /** Idle sub-reason. Present iff status === "idle" and the user interrupted the turn. */
  idleReason?: IdleReason;
  /** Spawn source. New starts always write it; legacy files may omit it. */
  spawnedBy?: SpawnedBy;
  /** Parent session handle. Present only when spawnedBy === "agent". */
  parentSession?: string;
  /** The `createdAt` of the parent: a later session can take its handle. */
  parentCreatedAt?: string;
  /** Provider session id passed to --resume. Origin is unknown for resumed threads. */
  resumedFrom?: string;
  /** Transient line-2 content for the current attention state (the question, the
   *  permission request, or the idle final-message opening). CLI-owned: written
   *  by `setStatus` (cleared on every status/reason edge) + the hook handler
   *  (filled from the event payload). Sanitized + clamped via `clampNotice`. */
  notice?: string;
  /** ISO time of the last message of the user. A message of another agent, the end of a
   *  background task and a timer do not count. */
  userAt?: string;
  /** The turn that is open, as the hook payloads name it. Present only when they do, and
   *  never while the session is `idle` or `crashed`. */
  turn?: SessionTurn;
  /** The ids of the turns that ended or were replaced, the last one at the end: their late
   *  hooks change nothing. */
  pastTurns?: string[];
  /** The tmux pane of the agent (`%12`), in a tmux session that yaco did not start. Such
   *  an agent has no wrapper: its session ends with its process, and the pane stays. */
  pane?: string;
  /** With `pane`, on Linux: the start time of `pid`, which another process can have later. */
  processStart?: string;
}

export interface SessionQuestion {
  text: string;
  at: string;
}

export interface SessionTurn {
  id: string;
  startedAt: string;
  /** What the agent asked while it goes on with its work, until the user says something. */
  question?: SessionQuestion;
}

/** SessionState extended with runtime-only status values (never persisted). */
export type RuntimeSessionState = Omit<SessionState, "status"> & {
  status: SessionStatus | "stopped";
};

/** Mutable status-bearing shape: both SessionState and RuntimeSessionState satisfy it. */
type StatusWritable = {
  status: string;
  blockReason?: BlockReason;
  idleReason?: IdleReason;
  statusEnteredAt?: string;
  notice?: string;
  turn?: SessionTurn;
  pastTurns?: string[];
};

/** Write status and blockReason atomically, preserving the invariant
 *  `blockReason` is set only when status === "blocked". A non-blocked status (or a
 *  blocked status with no reason) clears blockReason. In-place mutator: callers
 *  (send.ts, status.ts, hook-event.ts) own a mutable session-state object.
 *
 *  Stamps `statusEnteredAt` (ISO now) and clears `notice` on a real EDGE — a
 *  status transition OR a blocked-reason change. The durable status-edge
 *  generation key (`<kind>:<subject>:<statusEnteredAt>`) is derived from
 *  `statusEnteredAt`, so a direct `blocked(question) → blocked(permission)` must
 *  mint a fresh generation, not inherit the prior block's tombstone/history row.
 *  Re-affirming the same (status, reason) leaves both untouched, so re-seeing the
 *  same edge never re-mints a generation (the recurrence fix, spec §4). The
 *  notice resets with the edge; the caller refills it from a payload afterward. */
export function setStatus<T extends StatusWritable>(
  state: T,
  status: T["status"],
  reason?: BlockReason,
): void {
  const reasonChanged = status === "blocked" && state.blockReason !== reason;
  if (state.status !== status || reasonChanged) {
    state.statusEnteredAt = new Date().toISOString();
    delete state.notice;
    delete state.idleReason;
  }
  state.status = status;
  if (status === "blocked" && reason) {
    state.blockReason = reason;
  } else {
    delete state.blockReason;
  }
  if (status !== "idle") delete state.idleReason;
  if (status === "idle" || status === "crashed") endTurn(state);
}

/** A hook comes seconds late, not turns; this bounds the state file. */
const PAST_TURNS = 8;

/** `id` is over: the open turn, or one that no hook opened. */
export function endTurn(state: StatusWritable, id = state.turn?.id): void {
  if (state.turn?.id === id) delete state.turn;
  if (id) state.pastTurns = [...(state.pastTurns ?? []).filter((past) => past !== id), id].slice(-PAST_TURNS);
}

/** Make `id` the open turn. A turn that is open already keeps its start: a prompt that is
 *  queued during a turn names that turn. */
export function openTurn(state: SessionState, id: string): void {
  if (state.turn?.id === id) return;
  endTurn(state);
  state.pastTurns = state.pastTurns?.filter((past) => past !== id);
  state.turn = { id, startedAt: new Date().toISOString() };
}

/** Sentinel sessionId written before the hook reports the real one. */
export const PENDING_SESSION_ID = "pending:awaiting-first-prompt";

export function isResolvedSessionId(sessionId: string | undefined | null): sessionId is string {
  return Boolean(sessionId && sessionId !== PENDING_SESSION_ID);
}

/** Provider hook events recognized by the TS hook-event handler. */
export type HookEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "Stop"
  | "StopFailure"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "PreToolUse"
  | "PermissionRequest"
  | "Notification"
  | "PreCompact"
  | "PostCompact"
  | "SessionEnd";

const VALID_NAME = /^[a-zA-Z0-9_-]+$/;

/** Non-throwing handle-syntax check (for ambient env-derived handles). */
export function isValidSessionHandle(name: string): boolean {
  return VALID_NAME.test(name);
}

export function validateName(name: string): void {
  if (!VALID_NAME.test(name)) {
    throw new CliError(
      ErrCode.USAGE,
      `Invalid session name: "${name}". Only alphanumeric, hyphens, and underscores allowed.`,
    );
  }
}

/** Extract --name / -n value from args (last occurrence wins). */
export function extractName(args: string[]): string | undefined {
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if ((arg === "--name" || arg === "-n") && i + 1 < args.length) {
      name = args[i + 1];
      i++;
    } else if (arg.startsWith("--name=")) {
      name = arg.slice("--name=".length);
    }
  }
  return name;
}

const ANSI_REGEX =
  /[\u001B\u009B][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]/g;
const ANSI_OSC_REGEX = /\u001B\][\s\S]*?(?:\u0007|\u001B\\|\u009C)/g;
const C1_CONTROL_REGEX = /[\u0080-\u009F]/g;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** What each rule below needs: a text of megabytes most often has none of it. */
const ANY_CONTROL_REGEX = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

export function stripAnsi(text: string): string {
  if (!ANY_CONTROL_REGEX.test(text)) return text;
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(ANSI_OSC_REGEX, "")
    .replace(ANSI_REGEX, "")
    .replace(C1_CONTROL_REGEX, "")
    .replace(CONTROL_CHARS_REGEX, "");
}

/** Max characters of `notice` retained (before the ellipsis). The notice now
 *  carries the agent's (near-)full final message: the app's voice read-back
 *  paraphrases it into spoken text, while the toast / panel / OS-notification
 *  clamp it to a short teaser at render. A generous bound keeps real messages
 *  intact while bounding durable events.jsonl retention + synth latency. */
export const NOTICE_MAX = 2000;

/** Sanitize + clamp line-2 content for `SessionState.notice`. Strips ANSI / C0 /
 *  C1 controls (via stripAnsi), collapses all whitespace + newlines to single
 *  spaces, trims, and cuts to `max` chars with a trailing ellipsis. Pure —
 *  no tmux/hook deps — so it lives here and is re-exported for app/server. */
export function clampNotice(text: string, max = NOTICE_MAX): string {
  const cleaned = stripAnsi(text).replace(/\s+/g, " ").trim();
  // Count + slice by Unicode codepoints (not UTF-16 code units), so the bound is
  // consistent for non-BMP text (emoji, CJK-ext) and a char at the boundary is
  // never split into a lone surrogate — the notice is durable in events.jsonl,
  // where a lone surrogate would be invalid UTF-8.
  const cps = [...cleaned];
  if (cps.length <= max) return cleaned;
  return `${cps.slice(0, max).join("")}…`;
}

/** The end of a closing message is where it asks the user something. */
const CLOSING_TAIL = 300;

/** The notice of a closing message: a long one loses its middle and not its end. */
export function clampClosing(text: string): string {
  const cps = [...clampNotice(text, Infinity)];
  if (cps.length <= NOTICE_MAX) return cps.join("");
  return `${cps.slice(0, NOTICE_MAX - CLOSING_TAIL - 1).join("")}…${cps.slice(-CLOSING_TAIL).join("")}`;
}

const randomHex = (bytes: number): string =>
  Math.floor(Math.random() * 256 ** bytes).toString(16).padStart(bytes * 2, "0");

export function shortHash(): string {
  return randomHex(2);
}

export function resolveName(
  baseName: string,
  existsFn: (name: string) => boolean,
): string {
  if (!existsFn(baseName)) return baseName;
  for (let i = 2; i <= 99; i++) {
    const candidate = `${baseName}-${i}`;
    if (!existsFn(candidate)) return candidate;
  }
  return `${baseName}-${shortHash()}`;
}

export function buildDefaultSessionName(provider: string): string {
  const pick = (list: readonly string[]) =>
    list[Math.floor(Math.random() * list.length)]!;
  const hex = randomHex(3);
  return `${provider}-${pick(ADJECTIVES)}-${pick(ADJECTIVES)}-${pick(NOUNS)}-${hex}`;
}
