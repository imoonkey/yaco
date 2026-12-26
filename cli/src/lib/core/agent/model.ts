import { CliError, ErrCode } from "../errors.ts";
import { ADJECTIVES, NOUNS } from "./words.ts";

export type SessionStatus = "starting" | "idle" | "processing" | "blocked" | "crashed";

export type BlockReason = "permission" | "question" | "trust";

/** `limit`: the usage limit of the provider ended the turn. */
export type IdleReason = "interrupted" | "limit";

/** Claude reports a short overload with the same error, and says so in the text. */
export const isUsageLimit = (text: string): boolean => !text.includes("not your usage limit");

const SPAWNERS = ["user:web", "user:terminal", "agent", "schedule"] as const;
export type SpawnedBy = (typeof SPAWNERS)[number];
export const isSpawnedBy = (value: unknown): value is SpawnedBy => (SPAWNERS as readonly unknown[]).includes(value);

export interface SessionState {
  handle: string;
  provider: string;
  sessionPath: string;
  pid: number;
  sessionId: string;
  status: SessionStatus;
  createdAt: string;
  statusEnteredAt?: string;
  exitCode?: number;
  blockReason?: BlockReason;
  idleReason?: IdleReason;
  spawnedBy?: SpawnedBy;
  parentSession?: string;
  parentCreatedAt?: string;
  parentSessionId?: string;
  resumedFrom?: string;
  /** What a restore gives the provider again. Absent when one of the flags is not known to yaco. */
  startFlags?: string[];
  /** Of the last hook that told it, in the words of the provider. */
  permissionMode?: string;
  /** Only in the file of a lost session. */
  lostAt?: string;
  /** It was alone on its tmux server, whose end is also that of its last session. */
  wasAlone?: boolean;
  /** When a restore started it. */
  restoredAt?: string[];
  /** It started with an open inbox. -> See: `inbox.ts` */
  inbox?: true;
  notice?: string;
  userAt?: string;
  /** A slash command that a schedule sent: it has no mark, and its hook tells no sender. */
  scheduledCommand?: string;
  turn?: SessionTurn;
  pastTurns?: string[];
  beforeCompact?: IdleEdge;
  /** A compaction runs, by the hooks. */
  compacting?: true;
  /** The tmux pane of the agent (`%12`), in a tmux session that yaco did not start. Such an agent
   * has no wrapper: its session ends with its process, and the pane stays. */
  pane?: string;
  /** With `pane`, on Linux: the start time of `pid`, which another process can have later. */
  processStart?: string;
}

/** The start flags can hold a value that is only for the provider. */
export const withoutPrivate = <T extends { startFlags?: string[] }>({ startFlags: _, ...shown }: T): Omit<T, "startFlags"> => shown;

export interface SessionQuestion {
  text: string;
  at: string;
}

export interface SessionTurn {
  id: string;
  startedAt: string;
  question?: SessionQuestion;
}

export type RuntimeSessionState = Omit<SessionState, "status"> & {
  status: SessionStatus | "stopped";
};

/** A `/compact` is no turn: at its end the session is idle as it was before. */
export type IdleEdge = Pick<SessionState, "statusEnteredAt" | "idleReason" | "notice">;

/** A new `statusEnteredAt` only for a real change, also from one `blockReason` to another: the id
 * of a notification comes from it, and the same state seen again must not notify again. */
export function setStatus(state: SessionState, status: SessionStatus, reason?: BlockReason): void {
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
  if (status === "idle" || status === "crashed") {
    endTurn(state);
    if (status === "idle") Object.assign(state, state.beforeCompact);
    delete state.beforeCompact;
    delete state.compacting;
  }
}

/** It works from now on. A send of `/compact` can have done this already. */
export function startCompact(state: SessionState): void {
  const { status, statusEnteredAt, idleReason, notice } = state;
  setStatus(state, "processing");
  if (status === "idle") state.beforeCompact = { statusEnteredAt, idleReason, notice };
}

const PAST_TURNS = 8;

export function endTurn(state: SessionState, id = state.turn?.id): void {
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

/** The sender of a message that yaco itself writes. No session can have it, so an agent cannot send
 * one that looks the same. */
export const APP_SENDER = "yaco-app";
export const SCHEDULE_SENDER = "yaco-schedule";
const YACO_SENDERS: readonly string[] = [APP_SENDER, SCHEDULE_SENDER];

export function isValidSessionHandle(name: string): boolean {
  return VALID_NAME.test(name) && !YACO_SENDERS.includes(name);
}

export function validateName(name: string): void {
  if (YACO_SENDERS.includes(name)) throw new CliError(ErrCode.USAGE, `Invalid session name: "${name}" is a name of yaco itself.`);
  if (!VALID_NAME.test(name)) {
    throw new CliError(
      ErrCode.USAGE,
      `Invalid session name: "${name}". Only alphanumeric, hyphens, and underscores allowed.`,
    );
  }
}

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

/** A cut can leave one half of a character, which is no valid UTF-8. */
export const wholeChars = (text: string): string => text.replace(/\p{Cs}/gu, "");

export const NOTICE_MAX = 2000;

export function clampNotice(text: string, max = NOTICE_MAX): string {
  const cleaned = stripAnsi(text).replace(/\s+/g, " ").trim();
  // By code points: half of a surrogate pair is invalid UTF-8 in `events.jsonl`.
  const cps = [...cleaned];
  if (cps.length <= max) return cleaned;
  return `${cps.slice(0, max).join("")}…`;
}

const CLOSING_TAIL = 300;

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

/** By the words too: a name with a date at its end can have the same form. */
export function isDefaultSessionName(name: string, provider: string): boolean {
  const [, first, second, noun] = name.startsWith(`${provider}-`) ? /^-([a-z]+)-([a-z]+)-([a-z]+)-[0-9a-f]{6}(?:-\d+)?$/.exec(name.slice(provider.length)) ?? [] : [];
  return noun !== undefined && ADJECTIVES.includes(first!) && ADJECTIVES.includes(second!) && NOUNS.includes(noun);
}
