/** No polling here: exported modules reach this file. The loop is in `follow.ts`. -> See:
 * `doc/main/cli/exports.md` */

import { open, readdir, stat } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { encodeClaudeCwd } from "../../project/encode.ts";
import { isHiddenRecord } from "../agent-message.ts";
import { isResolvedSessionId, isUsageLimit, type IdleReason, type SessionState } from "../model.ts";
import { userHome } from "./provider-home.ts";
import { turnEndOf } from "./turn-end.ts";
import type { AgentOutputEvent, OutputCursor, ProviderOutput } from "./types.ts";

type LogTarget = Pick<SessionState, "sessionId" | "sessionPath">;

// Opaque for the app. `output-follow` takes the path from the session and only checks the token
// against it, so that a caller cannot read another file with `--cursor`.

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

/** Each question with its options. */
export function questionTexts(questions: ClaudeQuestion[]): string[] {
  return questions.map((q) => {
    const head = q.question?.trim() || q.header?.trim() || "(no question text)";
    const opts = (q.options ?? [])
      .map((o, i) => {
        const label = o.label?.trim() || `option ${i + 1}`;
        const desc = o.description?.trim();
        return desc ? `${i + 1}) ${label} — ${desc}` : `${i + 1}) ${label}`;
      })
      .join("\n");
    return opts ? `${head}\n\n${opts}` : head;
  });
}

export const formatQuestion = (questions: ClaudeQuestion[]): string =>
  questionTexts(questions).map((text) => `🤔 Agent asks: ${text}`).join("\n\n");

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
  }

  const text = textParts.join("\n").trim();
  if (questions.length > 0) {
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
      return existsSync(claudeLogPath(session));
    },
    classifyLine: classifyClaude,
  };
}

export interface TranscriptTurnState {
  status: "idle" | "processing";
  idleReason?: IdleReason;
  notice?: string;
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

/** The plan that this turn of Codex wrote. It is in the log before the Stop hook runs. */
export async function codexPlanOf(path: string, turnId: string): Promise<string | null> {
  for (const line of ((await tailLines(path)) ?? []).reverse()) {
    if (!line.includes(turnId) || !line.includes('"Plan"')) continue;
    try {
      const { payload } = JSON.parse(line);
      if (payload.type === "item_completed" && payload.turn_id === turnId && payload.item.type === "Plan") return payload.item.text;
    } catch { /* The last line is still being written. */ }
  }
  return null;
}

/** A turn that asks for much can log more than the 256 KB of the other reads. */
const REVIEWER_TAIL_BYTES = 8 * 1024 * 1024;

/** With these settings a second model decides the requests of the turn. Codex runs the hook of the
 * request before it, and opens no dialog. */
export async function codexReviewsRequests(path: string, turnId: string): Promise<boolean> {
  for (const line of ((await tailLines(path, REVIEWER_TAIL_BYTES)) ?? []).reverse()) {
    if (!line.includes('"turn_context"')) continue;
    try {
      const { payload } = JSON.parse(line);
      if (payload.turn_id === turnId) return payload.approvals_reviewer === "auto_review" && payload.approval_policy === "on-request";
    } catch { /* The last line is still being written. */ }
  }
  return false;
}

export function claudeUserInterrupt(content: unknown): boolean {
  if (typeof content === "string") return content.startsWith("[Request interrupted by user");
  if (!Array.isArray(content)) return false;
  return content.some((block) => {
    if (!block || typeof block !== "object") return false;
    const b = block as { type?: unknown; text?: unknown };
    return b.type === "text" && typeof b.text === "string" && b.text.startsWith("[Request interrupted by user");
  });
}

const LOCAL_RECORD = /^\s*<(command-name|local-command-stdout|local-command-stderr)>/;

/** What Claude logs for `/compact` or `/rename`: text in the place of the user that starts no
 * turn. A skill, which starts one, has `<command-message>` first, and `!ls` starts one too. */
export function isLocalRecord(entry: { type?: unknown; content?: unknown; message?: { content?: unknown } }): boolean {
  const content = entry.type === "system" ? entry.content : entry.message?.content;
  const text = Array.isArray(content) ? (content[0] as { text?: unknown } | undefined)?.text : content;
  return typeof text === "string" && LOCAL_RECORD.test(text);
}

function failedTurn(line: string): TranscriptTurnState | null {
  const end = turnEndOf(line);
  if (end?.kind !== "failed") return null;
  return { status: "idle", notice: end.text, ...(end.isRateLimit && isUsageLimit(end.text) && { idleReason: "limit" }) };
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
    origin?: { kind?: unknown } | null;
    isCompactSummary?: unknown;
    message?: { stop_reason?: unknown; content?: unknown };
  };
  if (e.isSidechain === true || isHiddenRecord(e) || e.isCompactSummary === true || isLocalRecord(e)) return null;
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

function codexSessionsRoot(): string {
  return join(userHome(), ".codex", "sessions");
}

/** From the newest day back, for each day the rollouts of this session, oldest first. A rewind
 * opens a new file (`rollout-<time>-<sessionId>_<segmentId>.jsonl`), and the old one gets
 * nothing more. Lazy: the live one is in the first day. */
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
      return (await resolveCodexLogPath(session)) !== null;
    },
    classifyLine: classifyCodex,
  };
}

export function resolveClaudeLogPath(session: LogTarget): string | null {
  return isResolvedSessionId(session.sessionId) ? claudeLogPath(session) : null;
}

export async function resolveCodexLogPath(
  session: Pick<SessionState, "sessionId">,
): Promise<string | null> {
  if (!isResolvedSessionId(session.sessionId)) return null;
  for await (const rollouts of codexLogDays(session.sessionId)) return rollouts.at(-1)!;
  return null;
}

/** The newest day first, and the first file of each day: a label is the opening prompt, and a
 * later file of that day must not win. */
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
    const state = failedTurn(line) ?? parseLine(line);
    if (state) return state;
  }
  return null;
}

export async function turnStateFromTranscript(session: SessionState, claudeLog?: string): Promise<TranscriptTurnState | null> {
  if (session.provider === "claude") return lastTurnState(claudeLog ?? resolveClaudeLogPath(session), parseClaudeTurnLine);
  if (session.provider === "codex") return lastTurnState(await resolveCodexLogPath(session), parseCodexTurnLine);
  return null;
}

export const NEWLINE = 0x0a;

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

/** In chunks, so that no read depends on the size of the log. It splits at a newline only:
 * `node:readline` also splits at U+2028 and U+2029, which JSON has unescaped in a text. */
export async function* readLines(path: string, from = 0, to = Infinity): AsyncGenerator<string> {
  if (to <= from) return;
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
