import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { claudeJobOf, isMovedConversation } from "../../lib/core/agent/claude-job.ts";
import { getProvider, hasProvider } from "../../lib/core/agent/providers/index.ts";
import { decodeCursorToken } from "../../lib/core/agent/providers/output.ts";
import {
  followOutput,
  DEFAULT_MAX_LIFETIME_MS,
  type FollowEndReason,
  type FollowFrame,
} from "../../lib/core/agent/providers/follow.ts";
import { hasPrompt, wentOn } from "../../lib/core/agent/providers/last-turn.ts";
import { isTurnRecord, turnEndOf, type TurnEnd } from "../../lib/core/agent/providers/turn-end.ts";
import type { AgentOutputEvent, OutputCursor, ProviderOutput } from "../../lib/core/agent/providers/types.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { assertStarted } from "../../lib/core/agent/startup-screen.ts";
import { followSession, readState } from "../../lib/core/agent/session-state.ts";
import { checkSessionAlive } from "../../lib/core/agent/tmux.ts";

export function resolveOutput(handle: string): { state: SessionState; output: ProviderOutput } {
  // Before the read: a handle such as `../foo` must not reach a file outside the sessions folder.
  validateName(handle);
  const state = readState(handle);
  if (!state) {
    throw new CliError(ErrCode.NOT_FOUND, `no live session named "${handle}"`);
  }
  if (!hasProvider(state.provider)) {
    throw new CliError(ErrCode.INVALID, `provider "${state.provider}" has no registered adapter`);
  }
  const output = getProvider(state.provider).output;
  if (!output) {
    throw new CliError(ErrCode.INVALID, `provider "${state.provider}" does not support output streaming`);
  }
  return { state, output };
}

export async function runOutputCursor(handle: string): Promise<OutputCursor> {
  const { state, output } = resolveOutput(handle);
  const cursor = await output.resolveCursor(state);
  if (!cursor) {
    throw new CliError(ErrCode.NOT_FOUND, `no provider output log yet for "${handle}"`);
  }
  return cursor;
}

export interface OutputFollowArgs {
  handle: string;
  cursor?: string;
  offset?: number;
  maxLifetimeMs?: number;
}

export interface FrameWriter {
  write(line: string): void;
}

function envMaxLifetimeMs(): number | undefined {
  const raw = process.env["YACO_OUTPUT_FOLLOW_MAX_MS"];
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Before the first frame: a bad offset must not reach the follower as NaN. */
export function parseByteOffset(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new CliError(
      ErrCode.USAGE,
      `--offset requires a non-negative integer (got: ${raw ?? "<missing>"})`,
    );
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n)) {
    throw new CliError(ErrCode.USAGE, `--offset out of range: ${raw}`);
  }
  return n;
}

export const OUTPUT_FOLLOW_USAGE =
  "yaco agent output-follow <name> [--cursor <token>] [--offset <bytes>] [--json]";

export function requireCursorValue(usage: string, value: string | undefined): string {
  if (value === undefined || value === "" || value.startsWith("-")) {
    throw new CliError(ErrCode.USAGE, `${usage} (--cursor requires a value)`);
  }
  return value;
}

export function parseOutputFollowArgs(args: string[]): OutputFollowArgs {
  let handle: string | undefined;
  let cursor: string | undefined;
  let offset: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") continue;
    if (arg === "--cursor") { cursor = requireCursorValue(OUTPUT_FOLLOW_USAGE, args[++i]); continue; }
    if (arg.startsWith("--cursor=")) { cursor = requireCursorValue(OUTPUT_FOLLOW_USAGE, arg.slice("--cursor=".length)); continue; }
    if (arg === "--offset") { offset = parseByteOffset(args[++i]); continue; }
    if (arg.startsWith("--offset=")) { offset = parseByteOffset(arg.slice("--offset=".length)); continue; }
    if (arg.startsWith("-")) {
      throw new CliError(ErrCode.USAGE, `${OUTPUT_FOLLOW_USAGE} (unknown flag: ${arg})`);
    }
    if (handle === undefined) { handle = arg; continue; }
    throw new CliError(ErrCode.USAGE, `${OUTPUT_FOLLOW_USAGE} (unexpected argument: ${arg})`);
  }

  if (handle === undefined) {
    throw new CliError(ErrCode.USAGE, OUTPUT_FOLLOW_USAGE);
  }
  return { handle, cursor, offset };
}

/** `node:readline` also ends a line at U+2028 and U+2029, which JSON leaves as they are. */
const frameLine = (frame: FollowFrame): string =>
  `${JSON.stringify(frame).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}\n`;

export async function runOutputFollow(
  args: OutputFollowArgs,
  writer: FrameWriter,
  signal?: { aborted: boolean },
): Promise<void> {
  const { state, output } = resolveOutput(args.handle);

  // Only the binding of the token counts. Its path is never read: `--cursor /etc/passwd` must fail.
  const decoded = args.cursor === undefined ? null : decodeCursorToken(args.cursor);
  if (args.cursor !== undefined) {
    if (!decoded || decoded.provider !== state.provider || decoded.sessionId !== state.sessionId) {
      throw new CliError(ErrCode.INVALID, `cursor token does not match session "${args.handle}"`);
    }
  }

  const cursor = await output.resolveCursor(state);
  const sourcePath = cursor ? decodeCursorToken(cursor.token)?.path : undefined;
  if (!cursor || !sourcePath) {
    throw new CliError(ErrCode.NOT_FOUND, `no provider output log yet for "${args.handle}"`);
  }
  // A Codex rewind moves the session to a new log, where the offset of the caller would point at
  // another turn's reply.
  if (decoded && decoded.path !== sourcePath) {
    throw new CliError(ErrCode.CONFLICT, `session "${args.handle}" moved to a new log after this cursor`);
  }

  await followOutput({
    sourcePath,
    startOffset: args.offset ?? cursor.offset,
    classify: (line) => output.classifyLine(line),
    emit: (frame) => writer.write(frameLine(frame)),
    maxLifetimeMs: args.maxLifetimeMs ?? envMaxLifetimeMs(),
    signal,
  });
}

export interface AgentCompletionResult {
  handle: string;
  provider: string;
  outcome: "final" | "question";
  text: string;
}

/** With `after` (ms), the time before a send or a start, older records are no answer, and the
 * session can have a new id since the cursor was taken. */
export type WaitOrigin =
  | { kind: "from-start"; after?: number }
  | { kind: "cursor"; token: string; offset: number; after?: number };

export interface WaitOptions {
  timeoutMs?: number;
  /** Refuse an answer that was old already when the wait began. */
  refuseOld?: boolean;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isAlive?: (handle: string) => boolean;
}

const WAIT_POLL_MS = 250;
const STARTUP_CHECK_MS = 2000;
/** The last line of a session that ended can still be on its way to the log. */
const DRAIN_POLLS = 4;
/** The user, or a message that waited, can go on after a turn without an answer. */
const TURN_END_SETTLE_MS = 5000;

/** Call it BEFORE the send, or a fast reply is lost. Without a log the wait reads from the start
 * and takes only an answer from now on: a resumed Codex session names its old log at its first
 * prompt. */
export async function resolveSendWaitOrigin(handle: string): Promise<WaitOrigin> {
  const { state, output } = resolveOutput(handle);
  const after = Date.now();
  const cursor = await output.resolveCursor(state);
  if (cursor) return { kind: "cursor", token: cursor.token, offset: cursor.offset, after };
  if (await output.logExists(state)) {
    throw new CliError(
      ErrCode.NOT_FOUND,
      `provider log exists but its cursor is unresolved for "${handle}"`,
    );
  }
  return { kind: "from-start", after };
}

/** Null when there is no log: the start must then fail, or the old answer returns. */
export async function resolveResumeCursor(
  provider: string,
  sessionId: string,
  sessionPath: string,
): Promise<{ token: string; offset: number } | null> {
  if (!hasProvider(provider)) return null;
  const output = getProvider(provider).output;
  if (!output) return null;
  const synthetic: SessionState = {
    handle: "",
    provider,
    sessionPath,
    pid: 0,
    sessionId,
    status: "idle",
    createdAt: "",
  };
  const cursor = await output.resolveCursor(synthetic);
  return cursor ? { token: cursor.token, offset: cursor.offset } : null;
}

export const waitsForUser = (handle: string, what: string, notice?: string): CliError =>
  new CliError(ErrCode.CONFLICT, `session "${handle}" waits for ${what}; its user must answer. It asks: ${notice || "see its terminal"}`);

/** `idle` does NOT complete a wait, and a session that ended is read to the end of its log first. */
export async function waitForAgentCompletion(
  handle: string,
  origin: WaitOrigin,
  options: WaitOptions = {},
): Promise<AgentCompletionResult> {
  const { state, output } = resolveOutput(handle);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const isAlive = options.isAlive ?? ((h) => checkSessionAlive(h) !== false);
  const pollMs = options.pollMs ?? WAIT_POLL_MS;
  const maxLifetimeMs = options.timeoutMs ?? DEFAULT_MAX_LIFETIME_MS;
  const start = now();
  // A rename during the wait moves the session, and a new one can take its name.
  const current = () => followSession(state) ?? state;
  const isGone = () => {
    const now = followSession(state);
    return (now === null && readState(handle) !== null) || !isAlive((now ?? state).handle);
  };

  // A start that an unknown screen holds writes no answer until its user acts.
  let startupCheckedAt = -Infinity;
  const checkStartup = () => {
    if (now() - startupCheckedAt < STARTUP_CHECK_MS) return;
    startupCheckedAt = now();
    assertStarted(current());
  };

  let startOffset = 0;
  let sourcePath: string | undefined;
  let followedId = state.sessionId;
  if (origin.kind === "cursor") {
    const decoded = decodeCursorToken(origin.token);
    if (!decoded || decoded.provider !== state.provider || (origin.after === undefined && decoded.sessionId !== state.sessionId)) {
      throw new CliError(ErrCode.INVALID, `cursor token does not match session "${handle}"`);
    }
    startOffset = origin.offset;
    followedId = decoded.sessionId;
    if (decoded.sessionId !== state.sessionId) sourcePath = decoded.path;
  }

  // The state is read again each time: Codex gets its session id at the first prompt.
  /** The size of the log when the wait began to read it. */
  let sizeAtStart = 0;
  while (!sourcePath) {
    const session = current();
    const cursor = await output.resolveCursor(session);
    sourcePath = cursor ? decodeCursorToken(cursor.token)?.path : undefined;
    if (sourcePath) {
      sizeAtStart = cursor!.offset;
      followedId = session.sessionId;
      break;
    }
    if (now() - start >= maxLifetimeMs || isGone()) {
      throw new CliError(ErrCode.NOT_FOUND, `no provider output log for "${handle}"`);
    }
    checkStartup();
    await sleep(pollMs);
  }

  let firstEvent: AgentOutputEvent | undefined;
  let eventEnd = 0;
  let turnEnd: (TurnEnd & { seenAt: number }) | undefined;
  let endReason: FollowEndReason | undefined;
  let drainedNoFinal = false;
  let drainLeft = DRAIN_POLLS;
  const signal = { aborted: false };

  // `followOutput` sleeps only at the end of the log.
  const onCaughtUp = async (ms: number) => {
    movedTo = await newLog();
    if (firstEvent || movedTo || (turnEnd && now() - turnEnd.seenAt >= TURN_END_SETTLE_MS)) {
      signal.aborted = true;
      return;
    }
    if (isGone()) {
      if (drainLeft-- <= 0) {
        drainedNoFinal = true;
        signal.aborted = true;
        return;
      }
    } else {
      drainLeft = DRAIN_POLLS;
      checkStartup();
    }
    await sleep(ms);
  };

  let path = sourcePath;
  let isElsewhere = false;
  /** Of two polls: Claude can write the files of a job during the first one. */
  const assertSameConversation = async ({ sessionId }: SessionState) => {
    const wasElsewhere = isElsewhere;
    isElsewhere = origin.kind === "cursor" && path === sourcePath && sessionId !== followedId && !(await hasPrompt(state, path, origin.offset));
    if (isElsewhere && wasElsewhere) {
      throw new CliError(ErrCode.CONFLICT, `session "${handle}" went on with another conversation. For its last answer: yaco agent wait ${handle} --idle`);
    }
  };
  /** Another conversation in the same session gives no answer to this wait. */
  const newLog = async () => {
    const session = current();
    const job = claudeJobOf(session);
    if (!job || !isMovedConversation(job) || job.movedFrom !== followedId) {
      await assertSameConversation(session);
      return undefined;
    }
    const cursor = await output.resolveCursor({ ...session, sessionId: job.sessionId });
    const newPath = cursor && decodeCursorToken(cursor.token)?.path;
    return newPath ? { path: newPath, ...job } : undefined;
  };
  let movedTo: Awaited<ReturnType<typeof newLog>>;
  /** In ms. Raised at a move: the new log starts with a copy of older records. */
  let skipUntil = origin.after ?? -Infinity;
  const timeOf = (line: string) => Date.parse((JSON.parse(line) as { timestamp?: string }).timestamp ?? "");
  const isOldRecord = (line: string) => timeOf(line) <= skipUntil;
  const isOfRunBefore = (line: string) => timeOf(line) < Date.parse(state.createdAt);
  const followStart = now();

  const follow = (from: number) => followOutput({
    sourcePath: path,
    startOffset: from,
    classify: (line) => {
      const end = turnEndOf(line);
      if (end) {
        if (!isOldRecord(line) && !isOfRunBefore(line)) turnEnd = { ...end, seenAt: now() };
        return null;
      }
      if (turnEnd && isTurnRecord(line)) turnEnd = undefined;
      const event = output.classifyLine(line);
      return event && !isOldRecord(line) ? event : null;
    },
    emit: (frame) => {
      if (frame.type === "event") {
        if ((frame.event.kind === "final" || frame.event.kind === "question") && !firstEvent) {
          firstEvent = frame.event;
          eventEnd = frame.nextOffset;
        }
      } else {
        endReason = frame.reason;
      }
    },
    now,
    sleep: onCaughtUp,
    pollMs,
    maxLifetimeMs: maxLifetimeMs - (now() - followStart),
    signal,
    // A session can die before the line break of its last record.
    flushPendingOnEnd: true,
  });

  await follow(startOffset);
  while (movedTo && !firstEvent) {
    ({ path, sessionId: followedId } = movedTo);
    skipUntil = Math.max(skipUntil, movedTo.movedAt);
    movedTo = undefined;
    sizeAtStart = 0;
    signal.aborted = false;
    await follow(0);
  }

  if (firstEvent) {
    const isOld = async () => eventEnd <= sizeAtStart && (state.resumedFrom !== undefined || await wentOn(state, path, eventEnd, sizeAtStart));
    if (options.refuseOld && await isOld()) {
      throw new CliError(
        ErrCode.CONFLICT,
        `the first answer of "${handle}" is an old one: the session went on after it, or was resumed. For the last answer: yaco agent wait ${handle} --idle`,
      );
    }
    return {
      handle,
      provider: state.provider,
      outcome: firstEvent.kind as "final" | "question",
      text: firstEvent.text,
    };
  }
  if (turnEnd?.kind === "interrupted") {
    throw new CliError(
      ErrCode.CONFLICT,
      `the turn of "${handle}" was interrupted, and gives no answer. For the next one: yaco agent wait ${handle} --idle`,
      { reason: "TURN_INTERRUPTED" },
    );
  }
  if (turnEnd?.kind === "silent") {
    const { handle: name, status, blockReason, notice } = current();
    if (status === "blocked" && blockReason === "permission") throw waitsForUser(name, "a permission", notice);
    throw new CliError(ErrCode.CONFLICT, `the turn of "${handle}" ended without an answer`, { reason: "TURN_SILENT" });
  }
  if (turnEnd) {
    throw new CliError(
      turnEnd.isRateLimit ? ErrCode.RATE_LIMIT : ErrCode.IO,
      `the turn of "${handle}" failed: ${turnEnd.text}`,
      { reason: "TURN_FAILED" },
    );
  }
  if (endReason === "error") {
    throw new CliError(ErrCode.IO, `failed to read provider output log for "${handle}"`);
  }
  if (drainedNoFinal) {
    throw new CliError(
      ErrCode.NOT_FOUND,
      `session "${handle}" ended without a final answer`,
      { reason: "ENDED_NO_FINAL" },
    );
  }
  throw new CliError(ErrCode.TIMEOUT, `timed out waiting for "${handle}" to complete`);
}

export function parseTimeoutMs(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new CliError(
      ErrCode.USAGE,
      `--timeout-ms requires a positive integer (got: ${raw ?? "<missing>"})`,
    );
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new CliError(ErrCode.USAGE, `--timeout-ms out of range: ${raw}`);
  }
  return n;
}
