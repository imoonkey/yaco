import { CliError, ErrCode } from "../errors.ts";
import { ADJECTIVES, NOUNS } from "./words.ts";

export type SessionStatus = "starting" | "idle" | "processing" | "blocked" | "crashed";

export type BlockReason = "permission" | "question" | "trust";

export type IdleReason = "interrupted";

export type SpawnedBy = "user:web" | "user:terminal" | "agent";

export interface SessionState {
  handle: string;
  provider: string;
  sessionPath: string;
  pid: number;
  sessionId: string;
  status: SessionStatus;
  createdAt: string;
  /** Each change of the status or of `blockReason` sets it. The app makes the id of a
   * notification from it. Absent in old files. */
  statusEnteredAt?: string;
  /** Only when `crashed`. */
  exitCode?: number;
  /** Only when `blocked`; absent there: an unknown startup screen. */
  blockReason?: BlockReason;
  /** Only when `idle`, after the user stopped the turn. */
  idleReason?: IdleReason;
  /** Absent in old files. */
  spawnedBy?: SpawnedBy;
  /** Only when `spawnedBy` is `agent`. */
  parentSession?: string;
  /** The `createdAt` of the parent: a later session can take its handle. */
  parentCreatedAt?: string;
  /** The id that went to `--resume`. */
  resumedFrom?: string;
  /** The question, the permission request, or the last message. `setStatus` clears it, and the
   * hook fills it through `clampNotice`. */
  notice?: string;
  /** A message of another agent, the end of a background task and a timer do not count. */
  userAt?: string;
  /** As the hook payloads name it. Never while the session is `idle` or `crashed`. */
  turn?: SessionTurn;
  /** Of the turns that ended or were replaced, the last one at the end: their late hooks change
   * nothing. */
  pastTurns?: string[];
  /** The tmux pane of the agent (`%12`), in a tmux session that yaco did not start. Such an agent
   * has no wrapper: its session ends with its process, and the pane stays. */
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

/** `stopped` is never in a file. */
export type RuntimeSessionState = Omit<SessionState, "status"> & {
  status: SessionStatus | "stopped";
};

type StatusWritable = {
  status: string;
  blockReason?: BlockReason;
  idleReason?: IdleReason;
  statusEnteredAt?: string;
  notice?: string;
  turn?: SessionTurn;
  pastTurns?: string[];
};

/** A new `statusEnteredAt` only for a real change, also from one `blockReason` to another: the id
 * of a notification comes from it, and the same state seen again must not notify again. */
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

/** `id` can also be a turn that no hook opened. */
export function endTurn(state: StatusWritable, id = state.turn?.id): void {
  if (state.turn?.id === id) delete state.turn;
  if (id) state.pastTurns = [...(state.pastTurns ?? []).filter((past) => past !== id), id].slice(-PAST_TURNS);
}

/** A turn that is open already keeps its start: a prompt that is queued during a turn names that
 * turn. */
export function openTurn(state: SessionState, id: string): void {
  if (state.turn?.id === id) return;
  endTurn(state);
  state.pastTurns = state.pastTurns?.filter((past) => past !== id);
  state.turn = { id, startedAt: new Date().toISOString() };
}

/** Until a hook tells the real id. */
export const PENDING_SESSION_ID = "pending:awaiting-first-prompt";

export function isResolvedSessionId(sessionId: string | undefined | null): sessionId is string {
  return Boolean(sessionId && sessionId !== PENDING_SESSION_ID);
}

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

/** For a handle from the environment: does not throw. */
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

/** The last one wins. */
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

/** The voice of the app speaks from it, and the views cut it shorter. The limit is for the size
 * of `events.jsonl`. */
export const NOTICE_MAX = 2000;

export function clampNotice(text: string, max = NOTICE_MAX): string {
  const cleaned = stripAnsi(text).replace(/\s+/g, " ").trim();
  // By code points: half of a surrogate pair is invalid UTF-8 in `events.jsonl`.
  const cps = [...cleaned];
  if (cps.length <= max) return cleaned;
  return `${cps.slice(0, max).join("")}…`;
}

/** The end of a closing message is where it asks the user something. */
const CLOSING_TAIL = 300;

/** A long one loses its middle and not its end. */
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
