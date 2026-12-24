/** Provider output cursor resolution and line classification.
 *
 *  Claude and Codex persist a structured per-turn JSONL log. This module
 *  co-locates each provider's log location, cursor resolution and line
 *  classification (the `ProviderOutput` capability, mirroring `claudeHistory()`
 *  / `codexHistory()` in `history.ts`), so one place knows where a provider
 *  writes and how to read a line of it.
 *
 *  It is the read half only: the polling tailer that drives `output-follow`
 *  lives in `follow.ts`, because a polling loop is banned from every closure
 *  `package.json#exports` publishes and this module is reached from the
 *  exported message read (`message-read.ts`). -> See:
 *  `doc/main/cli/exports.md`. */

import { open, readdir, stat } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { encodeClaudeCwd } from "../../project/encode.ts";
import { isResolvedSessionId, type SessionState } from "../model.ts";
import { userHome } from "./provider-home.ts";
import type { AgentOutputEvent, OutputCursor, ProviderOutput } from "./types.ts";

/** What a provider log path is derived from. Spelled structurally rather than
 *  as the whole session because the summary read passes an explicit target that
 *  carries only these fields; a `SessionState` satisfies it unchanged. */
type LogTarget = Pick<SessionState, "sessionId" | "sessionPath">;

// -- Opaque cursor token --
//
// The token round-trips through app/server, which must treat it as opaque and
// never derive a path from it. Only CLI/provider code encodes/decodes it. A
// token binds {provider, sessionId, path}; `output-follow` re-resolves the read
// path from the session's own provider and validates the token's
// provider+sessionId, so a caller can never aim the follower at an arbitrary
// file via `--cursor`.

const CURSOR_TOKEN_PREFIX = "oc1_";

export interface CursorTokenData {
  provider: string;
  sessionId: string;
  path: string;
}

export function encodeCursorToken(data: CursorTokenData): string {
  const json = JSON.stringify({ provider: data.provider, sessionId: data.sessionId, path: data.path });
  return CURSOR_TOKEN_PREFIX + Buffer.from(json, "utf-8").toString("base64url");
}

export function decodeCursorToken(token: string): CursorTokenData | null {
  if (!token.startsWith(CURSOR_TOKEN_PREFIX)) return null;
  try {
    const json = Buffer.from(token.slice(CURSOR_TOKEN_PREFIX.length), "base64url").toString("utf-8");
    const data = JSON.parse(json) as Partial<CursorTokenData>;
    if (
      typeof data?.provider === "string" &&
      typeof data.sessionId === "string" &&
      typeof data.path === "string"
    ) {
      return { provider: data.provider, sessionId: data.sessionId, path: data.path };
    }
  } catch {
    /* malformed token */
  }
  return null;
}

/** Stat a resolved log path into an opaque cursor bound to its session. */
async function cursorForPath(
  provider: string,
  sessionId: string,
  path: string,
): Promise<OutputCursor | null> {
  try {
    const st = await stat(path);
    return {
      token: encodeCursorToken({ provider, sessionId, path }),
      offset: st.size,
      sourceMtimeMs: st.mtimeMs,
    };
  } catch {
    return null;
  }
}

// -- Claude output --

function claudeLogPath(session: LogTarget): string {
  return join(
    userHome(),
    ".claude",
    "projects",
    encodeClaudeCwd(session.sessionPath),
    `${session.sessionId}.jsonl`,
  );
}

interface ClaudeMessage {
  stop_reason?: string;
  content?: unknown;
}

interface ClaudeBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: { questions?: ClaudeQuestion[] };
}

export interface ClaudeQuestion {
  question?: string;
  header?: string;
  options?: { label?: string; description?: string }[];
}

/** Render an AskUserQuestion tool input as the `question` event text. */
export function formatQuestion(questions: ClaudeQuestion[]): string {
  const blocks = questions.map((q) => {
    const head = q.question?.trim() || q.header?.trim() || "(no question text)";
    const opts = (q.options ?? [])
      .map((o, i) => {
        const label = o.label?.trim() || `option ${i + 1}`;
        const desc = o.description?.trim();
        return desc ? `${i + 1}) ${label} — ${desc}` : `${i + 1}) ${label}`;
      })
      .join("\n");
    return opts ? `🤔 Agent asks: ${head}\n\n${opts}` : `🤔 Agent asks: ${head}`;
  });
  return blocks.join("\n\n");
}

function classifyClaude(line: string): AgentOutputEvent | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const e = entry as { type?: string; message?: ClaudeMessage };
  if (e.type !== "assistant") return null;
  const msg = e.message;
  if (!msg || !Array.isArray(msg.content)) return null;
  const blocks = msg.content as ClaudeBlock[];

  const textParts: string[] = [];
  const questions: ClaudeQuestion[] = [];
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string") {
      textParts.push(b.text);
    } else if (b.type === "tool_use" && b.name === "AskUserQuestion") {
      const qs = b.input?.questions;
      if (Array.isArray(qs)) questions.push(...qs);
    }
    // skip thinking, other tool_use, tool_result
  }

  const text = textParts.join("\n").trim();
  if (questions.length > 0) {
    // One event per complete line: fold any preceding text into the question.
    const q = formatQuestion(questions);
    return { kind: "question", text: text ? `${text}\n\n${q}` : q };
  }

  if (!text) return null;
  return msg.stop_reason === "end_turn" ? { kind: "final", text } : { kind: "interim", text };
}

export function claudeOutput(): ProviderOutput {
  return {
    async resolveCursor(session) {
      if (!isResolvedSessionId(session.sessionId)) return null;
      return cursorForPath("claude", session.sessionId, claudeLogPath(session));
    },
    async logExists(session) {
      // Existence at the session's current log path is the signal — the
      // resolved-id guard that resolveCursor applies is intentionally skipped,
      // so a pending session that already wrote a log is still detected.
      return existsSync(claudeLogPath(session));
    },
    classifyLine: classifyClaude,
  };
}

export interface TranscriptTurnState {
  status: "idle" | "processing";
  idleReason?: "interrupted";
}

async function tailLines(path: string, tailBytes = 256 * 1024): Promise<string[] | null> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return null;
  }

  const from = size > tailBytes ? size - tailBytes : 0;
  let text: string;
  try {
    text = (await readRange(path, from, size)).toString("utf-8");
  } catch {
    return null;
  }

  if (from > 0) {
    let boundaryClean = false;
    try {
      boundaryClean = (await readRange(path, from - 1, from))[0] === NEWLINE;
    } catch {
      /* unreadable preceding byte — treat as mid-record */
    }
    if (!boundaryClean) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
  }

  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

/** Read the tail of a provider transcript and return the text of its LAST `final`
 *  event, or null when there is none / the file is unreadable. Used by the hook
 *  handler to fill the idle ("Your turn") notice from the agent's closing
 *  message. Reads only the trailing `tailBytes` (a final answer sits at the end
 *  of the turn), dropping a possibly-partial first line so a mid-record cut never
 *  misclassifies. Provider-agnostic: the caller passes the line classifier (e.g.
 *  `claudeOutput().classifyLine`); NO directory walk — the path is the Stop
 *  hook's own `transcript_path`. */
export async function lastFinalFromTranscript(
  path: string,
  classify: (line: string) => AgentOutputEvent | null,
  tailBytes = 256 * 1024,
): Promise<string | null> {
  const lines = await tailLines(path, tailBytes);
  if (!lines) return null;
  let last: string | null = null;
  for (const line of lines) {
    const event = classify(line);
    if (event?.kind === "final") last = event.text;
  }
  return last;
}

/** Who made the prompt that opened the turn `promptId` of Claude: `typed`, `system` for a
 *  timer. Null when the log does not say, or not yet. */
export async function promptSourceOf(path: string, promptId: string): Promise<string | null> {
  for (const line of (await tailLines(path)) ?? []) {
    if (!line.includes(promptId) || !line.includes('"promptSource"')) continue;
    try {
      const record = JSON.parse(line);
      if (record.type === "user" && record.promptId === promptId && typeof record.promptSource === "string") return record.promptSource;
    } catch { /* The last line is still being written. */ }
  }
  return null;
}

function claudeUserInterrupt(content: unknown): boolean {
  if (typeof content === "string") return content.startsWith("[Request interrupted by user");
  if (!Array.isArray(content)) return false;
  return content.some((block) => {
    if (!block || typeof block !== "object") return false;
    const b = block as { type?: unknown; text?: unknown };
    return b.type === "text" && typeof b.text === "string" && b.text.startsWith("[Request interrupted by user");
  });
}

const LOCAL_RECORD = /^\s*<(command-name|local-command-stdout|local-command-stderr)>/;

/** What Claude logs for `/compact` or `/rename`: text in the place of the user that starts
 *  no turn. A skill, which starts one, has `<command-message>` first, and `!ls` starts one too. */
export function isLocalRecord(entry: { type?: unknown; content?: unknown; message?: { content?: unknown } }): boolean {
  const content = entry.type === "system" ? entry.content : entry.message?.content;
  const text = Array.isArray(content) ? (content[0] as { text?: unknown } | undefined)?.text : content;
  return typeof text === "string" && LOCAL_RECORD.test(text);
}

function parseClaudeTurnLine(line: string): TranscriptTurnState | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object") return null;
  const e = entry as {
    type?: unknown;
    isSidechain?: unknown;
    isMeta?: unknown;
    isCompactSummary?: unknown;
    message?: { stop_reason?: unknown; content?: unknown };
  };
  if (e.isSidechain === true || e.isMeta === true || e.isCompactSummary === true || isLocalRecord(e)) return null;
  if (e.type === "assistant") {
    if (e.message?.stop_reason === "end_turn") return { status: "idle" };
    if (e.message?.stop_reason === "tool_use") return { status: "processing" };
    return null;
  }
  if (e.type === "user") {
    return claudeUserInterrupt(e.message?.content)
      ? { status: "idle", idleReason: "interrupted" }
      : { status: "processing" };
  }
  return null;
}

// -- Codex output --

function codexSessionsRoot(): string {
  return join(userHome(), ".codex", "sessions");
}

/** Walk ~/.codex/sessions/YYYY/MM/DD from the newest day back, yielding for each
 *  day that has any the rollouts naming this session, oldest first.
 *
 *  One session can own several: Codex opens a new segment
 *  (`rollout-<time>-<sessionId>_<segmentId>.jsonl`) when the user rewinds, also
 *  within one day, and never writes to the previous one again.
 *
 *  Lazy on purpose: a caller that wants the live rollout takes the first day and
 *  the walk stops there; the summary read, which keeps looking when a rollout
 *  yields no label, resumes the same walk instead of reimplementing it. */
async function* codexLogDays(sessionId: string): AsyncGenerator<string[]> {
  const root = codexSessionsRoot();
  if (!existsSync(root)) return;
  const descending = async (dir: string, pattern: RegExp): Promise<string[]> =>
    (await readdir(dir)).filter((s) => pattern.test(s)).sort().reverse();
  try {
    for (const year of await descending(root, /^\d{4}$/)) {
      const yearDir = join(root, year);
      for (const month of await descending(yearDir, /^\d{2}$/)) {
        const monthDir = join(yearDir, month);
        for (const day of await descending(monthDir, /^\d{2}$/)) {
          const dayDir = join(monthDir, day);
          const hits = (await readdir(dayDir))
            .filter((f) => f.includes(sessionId) && f.endsWith(".jsonl"))
            .sort();
          if (hits.length > 0) yield hits.map((f) => join(dayDir, f));
        }
      }
    }
  } catch {
    /* an unreadable directory ends the walk, as it always has */
  }
}

/** Codex's rollout event stream carries an agent message in two envelopes: a
 *  flat `agent_message` payload, and an `item_completed` payload wrapping an
 *  `AgentMessage` item whose text is split into content blocks. They differ
 *  only in where the same two facts sit, so both are read into one shape and
 *  classified once. Anything else — a different payload type, a non-message
 *  item, a message with no text — is not an agent message. */
function codexAgentMessage(payload: unknown): { phase: unknown; text: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as {
    type?: unknown;
    phase?: unknown;
    message?: unknown;
    item?: { type?: unknown; phase?: unknown; content?: unknown };
  };

  if (p.type === "agent_message") {
    return typeof p.message === "string" ? { phase: p.phase, text: p.message } : null;
  }
  if (p.type !== "item_completed" || p.item?.type !== "AgentMessage") return null;
  // Keyed on the block's own discriminator, not on "has a string `text`":
  // today `Text` is the only content variant Codex defines, so a second
  // text-bearing one would otherwise be folded into the answer silently.
  const blocks = Array.isArray(p.item.content) ? p.item.content : [];
  const text = blocks
    .filter((b): b is { type: string; text: string } =>
      Boolean(b) &&
      typeof b === "object" &&
      (b as { type?: unknown }).type === "Text" &&
      typeof (b as { text?: unknown }).text === "string",
    )
    .map((b) => b.text)
    .join("\n");
  return { phase: p.item.phase, text };
}

function classifyCodex(line: string): AgentOutputEvent | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const e = entry as { type?: string; payload?: unknown };
  if (e.type !== "event_msg") return null;
  const message = codexAgentMessage(e.payload);
  if (!message) return null;
  const text = message.text.trim();
  if (!text) return null;
  if (message.phase === "final_answer") return { kind: "final", text };
  if (message.phase === "commentary") return { kind: "interim", text };
  return null;
}

export function codexOutput(): ProviderOutput {
  return {
    async resolveCursor(session) {
      if (!isResolvedSessionId(session.sessionId)) return null;
      const path = await resolveCodexLogPath(session);
      return path ? cursorForPath("codex", session.sessionId, path) : null;
    },
    async logExists(session) {
      // A rollout file is only created once the first prompt is sent; a pending
      // (awaiting-first-prompt) session genuinely has none yet.
      return (await resolveCodexLogPath(session)) !== null;
    },
    classifyLine: classifyCodex,
  };
}

// -- Message-log path resolution (shared with `yaco agent messages`) --

/** Resolve the Claude message-log path for a session, or null until its id
 *  resolves. The same file the output cursor reads — exposed so the message
 *  inventory reader reuses one provider-path source and the pending guard. */
export function resolveClaudeLogPath(session: LogTarget): string | null {
  return isResolvedSessionId(session.sessionId) ? claudeLogPath(session) : null;
}

/** Resolve the rollout Codex writes to now — the newest one naming the session —
 *  or null until its id resolves and a rollout file exists. */
export async function resolveCodexLogPath(
  session: Pick<SessionState, "sessionId">,
): Promise<string | null> {
  if (!isResolvedSessionId(session.sessionId)) return null;
  for await (const rollouts of codexLogDays(session.sessionId)) return rollouts.at(-1)!;
  return null;
}

/** One Codex rollout per day naming this session, newest day first, for a caller
 *  that has to judge each one rather than take the live one. It is the first of
 *  its day: a label is the *opening* prompt, and a later segment of that day
 *  must not take precedence over it. Yields nothing until the id resolves. */
export async function* resolveCodexLogPaths(
  session: Pick<SessionState, "sessionId">,
): AsyncGenerator<string> {
  if (!isResolvedSessionId(session.sessionId)) return;
  for await (const rollouts of codexLogDays(session.sessionId)) yield rollouts[0]!;
}

function parseCodexTurnLine(line: string): TranscriptTurnState | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const e = entry as { type?: unknown; payload?: { type?: unknown; reason?: unknown } };
  if (e.type !== "event_msg") return null;
  if (e.payload?.type === "turn_aborted") {
    return e.payload.reason === "interrupted"
      ? { status: "idle", idleReason: "interrupted" }
      : { status: "idle" };
  }
  if (e.payload?.type === "task_complete") return { status: "idle" };
  if (e.payload?.type === "task_started") return { status: "processing" };
  return null;
}

async function lastTurnState(
  path: string | null,
  parseLine: (line: string) => TranscriptTurnState | null,
): Promise<TranscriptTurnState | null> {
  for (const line of ((path && await tailLines(path)) || []).reverse()) {
    const state = parseLine(line);
    if (state) return state;
  }
  return null;
}

export async function turnStateFromTranscript(session: SessionState): Promise<TranscriptTurnState | null> {
  if (session.provider === "claude") return lastTurnState(resolveClaudeLogPath(session), parseClaudeTurnLine);
  if (session.provider === "codex") return lastTurnState(await resolveCodexLogPath(session), parseCodexTurnLine);
  return null;
}

// -- Byte-range reads (shared with the follower in follow.ts) --

export const NEWLINE = 0x0a;

/** Read bytes `[from, to)` from a file as a Buffer; short reads (file shrank
 *  mid-read) return only the bytes actually read. */
export async function readRange(path: string, from: number, to: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const len = to - from;
    const buf = Buffer.alloc(len);
    const res = await fh.read(buf, 0, len, from);
    return res.bytesRead === len ? buf : buf.subarray(0, res.bytesRead);
  } finally {
    await fh.close();
  }
}

/** The lines of the bytes `[from, to)` of a log, in chunks, so that no read depends on its
 *  size. It splits at a newline only: `node:readline` also splits at U+2028 and U+2029,
 *  which JSON has unescaped in a text. */
export async function* readLines(path: string, from = 0, to = Infinity): AsyncGenerator<string> {
  let rest: Buffer[] = [];
  for await (const chunk of createReadStream(path, { start: from, end: to - 1, highWaterMark: 256 * 1024 }) as AsyncIterable<Buffer>) {
    let start = 0;
    for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
      yield Buffer.concat([...rest, chunk.subarray(start, nl)]).toString("utf-8");
      rest = [];
      start = nl + 1;
    }
    if (start < chunk.length) rest.push(chunk.subarray(start));
  }
  if (rest.length > 0) yield Buffer.concat(rest).toString("utf-8");
}
