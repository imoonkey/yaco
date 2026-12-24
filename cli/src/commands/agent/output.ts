/** `yaco agent output-cursor` / `output-follow` — provider reply streaming.
 *
 *  `output-cursor <handle>` resolves an opaque cursor into the session's
 *  provider log (token + byte offset + mtime). `output-follow <handle>` tails
 *  that log and writes structured NDJSON event frames until the turn's final
 *  answer, the defensive lifetime cap, caller termination, or a read error.
 *
 *  Provider-home resolution and JSONL parsing live in the provider adapters, so
 *  app/server consumes these surfaces instead of opening `~/.claude` /
 *  `~/.codex` itself. One provider turn is one `output-follow` subprocess that
 *  polls internally — not one subprocess per poll. */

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
import type { AgentOutputEvent, OutputCursor, ProviderOutput } from "../../lib/core/agent/providers/types.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { assertStarted } from "../../lib/core/agent/startup-screen.ts";
import { followSession, readState } from "../../lib/core/agent/session-state.ts";
import { checkSessionAlive } from "../../lib/core/agent/tmux.ts";

/** Resolve a live session's output-capable provider, or throw a typed error. */
export function resolveOutput(handle: string): { state: SessionState; output: ProviderOutput } {
  // Validate before any state read so a traversal handle (e.g. `../foo`) can
  // never aim `readState` at a `.json` outside the sessions dir — matching the
  // name validation every other session-targeted command (status/rename/kill)
  // applies. This surface is app/server-facing, so the handle is external input.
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
  /** Opaque cursor token from a prior `output-cursor` (resolved if omitted). */
  cursor?: string;
  /** Byte offset to resume from (defaults to the resolved cursor's offset). */
  offset?: number;
  /** Override the defensive lifetime cap (ms). */
  maxLifetimeMs?: number;
}

/** Sink for NDJSON frames — `process.stdout.write` in the CLI, an array in tests. */
export interface FrameWriter {
  write(line: string): void;
}

/** Read the operational lifetime-cap override, if set and valid. */
function envMaxLifetimeMs(): number | undefined {
  const raw = process.env["YACO_OUTPUT_FOLLOW_MAX_MS"];
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Validate a `--offset` flag value into a byte offset. Rejects missing,
 *  non-numeric, negative, fractional, and out-of-range values through the
 *  normal error envelope BEFORE any stream frame is emitted — a bad offset
 *  must never reach the follower as NaN. */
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

/** A `--cursor` value (split or equal form) must be present, non-empty, and not
 *  flag-like. This rejects malformed invocations (`--cursor` with no value,
 *  `--cursor ''` / `--cursor=`, `--cursor --all`) as USAGE before any state read
 *  or stream. Token binding to the session/provider is a separate check that
 *  surfaces well-formed-but-wrong tokens (foreign id, raw path) as INVALID. */
export function requireCursorValue(usage: string, value: string | undefined): string {
  if (value === undefined || value === "" || value.startsWith("-")) {
    throw new CliError(ErrCode.USAGE, `${usage} (--cursor requires a value)`);
  }
  return value;
}

/** Parse output-follow argv with a STRICT allowlist: exactly one handle plus
 *  only `--cursor`/`--cursor=`, `--offset`/`--offset=`, and `--json`. Any other
 *  flag-like token — including generic agent flags the shared parser would
 *  otherwise absorb (`--all`, `--wait`, `--stdin`, `--path`, `--name`,
 *  `--lines`, `--strip-ansi`) — fails with USAGE before the stream starts.
 *  `--offset` and `--cursor` values are validated here so a bad value never
 *  reaches state resolution or the follower. */
export function parseOutputFollowArgs(args: string[]): OutputFollowArgs {
  let handle: string | undefined;
  let cursor: string | undefined;
  let offset: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") continue; // envelope mode is the dispatcher's concern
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

/** A frame as one line for any reader: `node:readline` also ends a line at U+2028 and
 *  U+2029, which JSON leaves as they are. */
const frameLine = (frame: FollowFrame): string =>
  `${JSON.stringify(frame).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}\n`;

export async function runOutputFollow(
  args: OutputFollowArgs,
  writer: FrameWriter,
  signal?: { aborted: boolean },
): Promise<void> {
  const { state, output } = resolveOutput(args.handle);

  // A caller-supplied cursor must be one WE minted for THIS session/provider.
  // The token is opaque: we validate its provider+sessionId binding and never
  // use its embedded path as the read source, so `--cursor /etc/passwd` (or any
  // foreign token) is rejected rather than streamed.
  const decoded = args.cursor === undefined ? null : decodeCursorToken(args.cursor);
  if (args.cursor !== undefined) {
    if (!decoded || decoded.provider !== state.provider || decoded.sessionId !== state.sessionId) {
      throw new CliError(ErrCode.INVALID, `cursor token does not match session "${args.handle}"`);
    }
  }

  // Always re-resolve the read path from the session's own provider — never
  // from caller input.
  const cursor = await output.resolveCursor(state);
  const sourcePath = cursor ? decodeCursorToken(cursor.token)?.path : undefined;
  if (!cursor || !sourcePath) {
    throw new CliError(ErrCode.NOT_FOUND, `no provider output log yet for "${args.handle}"`);
  }
  // A Codex rewind moves the session to a new log, where the caller's offset
  // would point at another turn's reply.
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

// -- Completion wait --
//
// `waitForAgentCompletion` is the single provider-neutral path that turns a
// follow over the existing provider-output layer into one terminal result. It
// reuses `output.classifyLine` and `followOutput`; no second parser. The only
// extras over `output-follow` are: stop on the first `question` (not just
// `final`), and treat session death as "drain the log to EOF, then conclude".

/** The four-field, shell-friendly success shape. `sessionId` is intentionally
 *  omitted — it is derivable from `handle` via `agent status`. */
export interface AgentCompletionResult {
  handle: string;
  provider: string;
  outcome: "final" | "question";
  text: string;
}

/** Where the wait begins. `from-start` reads the provider log from byte 0;
 *  `cursor` resumes from a previously captured, session-bound cursor. */
export type WaitOrigin =
  | { kind: "from-start" }
  | { kind: "cursor"; token: string; offset: number;
    /** This process took it before a send, and the session can have a new id since then. */
    isOwn?: true };

export interface WaitOptions {
  /** Max lifetime before a TIMEOUT error (ms). */
  timeoutMs?: number;
  /** Refuse an answer that was old already when the wait began. */
  refuseOld?: boolean;
  /** Poll cadence while the log is quiet (ms). */
  pollMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Injectable sleep for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Liveness probe; default treats only a tmux-confirmed-dead session as gone. */
  isAlive?: (handle: string) => boolean;
}

const WAIT_POLL_MS = 250;
const STARTUP_CHECK_MS = 2000;
/** Bounded re-reads after a session is confirmed gone, to catch a trailing
 *  final/question line still being flushed before concluding ENDED_NO_FINAL. */
const DRAIN_POLLS = 4;

/** Pick the wait origin for `send --wait`, capturing the cursor BEFORE the send.
 *
 *  A resolved cursor means a prior provider log exists — wait from there so a
 *  fast reply cannot land between send and wait. A null cursor is only safe to
 *  treat as "wait from log start" when NO provider log FILE existed before the
 *  send (true first prompt / Codex `awaiting-first-prompt`). If a log file
 *  already exists but its cursor is momentarily unresolvable — e.g. a pending
 *  session whose id the hook has not backfilled yet — from-start would replay
 *  that log's OLD final after backfill, so we fail instead. The discriminator is
 *  the actual presence of a log file, never the session-id state. */
export async function resolveSendWaitOrigin(handle: string): Promise<WaitOrigin> {
  const { state, output } = resolveOutput(handle);
  const cursor = await output.resolveCursor(state);
  if (cursor) return { kind: "cursor", token: cursor.token, offset: cursor.offset, isOwn: true };
  if (await output.logExists(state)) {
    throw new CliError(
      ErrCode.NOT_FOUND,
      `provider log exists but its cursor is unresolved for "${handle}"`,
    );
  }
  return { kind: "from-start" };
}

/** Resolve a resume session's provider-log cursor from its resume id, before a
 *  resumed session is launched. Returns null when the provider does not support
 *  output streaming or the log cannot be found, so `start --wait` fails rather
 *  than risk replaying the resumed conversation's old final answer. */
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

/** Wait for a provider turn to reach a `final` or `question`, reading only the
 *  provider log (never tmux capture).
 *
 *  Race handling (per design state machine):
 *    - status going idle is NOT a completion signal — keep following;
 *    - on session death, drain the log to EOF (bounded re-read, not a fixed
 *      sleep) before concluding NOT_FOUND(reason=ENDED_NO_FINAL);
 *    - a `final`/`question` found during that drain is a normal success;
 *    - the lifetime cap is a TIMEOUT error, a read error is an IO error. */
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

  // A cursor origin must carry a token WE minted for THIS session/provider. A
  // malformed or foreign token is INVALID — we never read its embedded path.
  let startOffset = 0;
  let sourcePath: string | undefined;
  let followedId = state.sessionId;
  if (origin.kind === "cursor") {
    const decoded = decodeCursorToken(origin.token);
    if (!decoded || decoded.provider !== state.provider || (!origin.isOwn && decoded.sessionId !== state.sessionId)) {
      throw new CliError(ErrCode.INVALID, `cursor token does not match session "${handle}"`);
    }
    startOffset = origin.offset;
    followedId = decoded.sessionId;
    if (decoded.sessionId !== state.sessionId) sourcePath = decoded.path;
  }

  // Resolve the read path from the session's own provider, waiting (bounded by
  // the lifetime cap) for a not-yet-written log to appear. Re-read state each
  // poll so a pending→resolved sessionId (Codex first prompt) is picked up.
  /** The size of the log when the wait began to read it. */
  let sizeAtStart = 0;
  /** A log that goes on with another one starts with a copy of its records. */
  let copiedUntil = -Infinity;
  while (!sourcePath) {
    const session = current();
    const cursor = await output.resolveCursor(session);
    sourcePath = cursor ? decodeCursorToken(cursor.token)?.path : undefined;
    if (sourcePath) {
      sizeAtStart = cursor!.offset;
      followedId = session.sessionId;
      const job = claudeJobOf(session);
      if (job?.sessionId === followedId && isMovedConversation(job)) copiedUntil = job.movedAt;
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
  let endReason: FollowEndReason | undefined;
  let drainedNoFinal = false;
  let drainLeft = DRAIN_POLLS;
  const signal = { aborted: false };

  // `followOutput` only sleeps once it has read to EOF, so this hook is the
  // "caught up, nothing new" point. A captured question ends the wait; a dead
  // session is granted a bounded re-read before we conclude no final arrived.
  const onCaughtUp = async (ms: number) => {
    movedTo = await newLog();
    if (firstEvent || movedTo) {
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
  const isCopied = (line: string) => Date.parse((JSON.parse(line) as { timestamp?: string }).timestamp ?? "") <= copiedUntil;
  const followStart = now();

  const follow = (from: number) => followOutput({
    sourcePath: path,
    startOffset: from,
    classify: (line) => {
      const event = output.classifyLine(line);
      return event && !isCopied(line) ? event : null;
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
    // A session can die after writing its final record but before the closing
    // newline; flush that trailing record on end so the drain still finds it.
    flushPendingOnEnd: true,
  });

  await follow(startOffset);
  while (movedTo && !firstEvent) {
    ({ path, sessionId: followedId, movedAt: copiedUntil } = movedTo);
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

/** Parse a yaco-side `--timeout-ms` value into a positive integer (ms). Shared
 *  by `agent wait`, `start --wait`, and `send --wait`; these flags are parsed
 *  before provider passthrough and never forwarded to the provider CLI. */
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
