/** A project is a subtree of folders. Each provider gives its newest `limit + 1` rows by the SAME
 * key that the merge sorts by, so the cap is exact, also with `--since`, and `truncated` is
 * right. -> See: doc/main/cli/read-path.md */

import { open, readdir, readFile, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import { encodeClaudeCwd } from "../../project/encode.ts";
import { isPathDescendantOrEqual, normalizeProjectPath } from "../projection.ts";
import { readOrigins } from "../origin-read.ts";
import { isResolvedSessionId, type SpawnedBy } from "../model.ts";
import { codexThreadWindow } from "./codex-thread-window.ts";
import { claudeLogLabel } from "./log-label.ts";
import { clampLabel, firstMeaningfulMessage } from "./prompt-label.ts";
import { userHome } from "./provider-home.ts";
import type { HistorySession, HistoryWindow } from "./types.ts";

export const DEFAULT_HISTORY_LIMIT = 200;
const HEAD_BYTES = 16384;
const TAIL_BYTES = 65536;
/** A first prompt with a picture has up to about 1 MB. */
const LABEL_BYTES = 2 * 1024 * 1024;
const READ_CONCURRENCY = 8;
const INDEX_LINES_PER_CHUNK = 500;

export interface HistoryLiveSession {
  handle: string;
  sessionId: string;
  resumedFrom?: string | null;
  spawnedBy?: SpawnedBy | null;
  parentSession?: string | null;
}

type ProviderHistoryReader = (projectPath: string, cap: number) => Promise<HistorySession[]>;

async function chunked<T, R>(items: readonly T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += READ_CONCURRENCY) {
    out.push(...await Promise.all(items.slice(i, i + READ_CONCURRENCY).map(worker)));
    if (i + READ_CONCURRENCY < items.length) await yieldLoop();
  }
  return out;
}

function yieldLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

async function readSlice(path: string, position: number, length: number): Promise<string> {
  if (length <= 0) return "";
  let file;
  try {
    file = await open(path, "r");
  } catch {
    return "";
  }
  try {
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(buffer, 0, length, position);
    return buffer.toString("utf-8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

interface LogStamp { size: number; mtimeMs: number }

/** What a log says, until its size or time changes. A read that finds nothing can be a read that
 * failed, so it is not kept. */
function keptPerLog<T>(read: (path: string, size: number) => Promise<T | null>): (path: string, log: LogStamp) => Promise<T | null> {
  const kept = new Map<string, LogStamp & { value: T }>();
  return async (path, { size, mtimeMs }) => {
    const last = kept.get(path);
    if (last && last.size === size && last.mtimeMs === mtimeMs) return last.value;
    const value = await read(path, size);
    if (value === null) kept.delete(path);
    else kept.set(path, { size, mtimeMs, value });
    return value;
  };
}

function* linesFromEnd(text: string): Generator<string> {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line) yield line;
  }
}

function parseLastTitle(text: string): string | null {
  for (const line of linesFromEnd(text)) {
    if (!line.includes("custom-title")) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === "custom-title" && entry.customTitle) return entry.customTitle;
    } catch { /* the slice cut this line */ }
  }
  return null;
}

function parseEntryTimestamp(line: string): string | null {
  if (!line.includes('"timestamp"')) return null;
  try {
    const entry = JSON.parse(line);
    return typeof entry.timestamp === "string" && !Number.isNaN(Date.parse(entry.timestamp))
      ? entry.timestamp
      : null;
  } catch { return null; }
}

function parseFirstTimestamp(text: string): string | null {
  for (const line of text.split("\n")) {
    if (!line) continue;
    const ts = parseEntryTimestamp(line);
    if (ts) return ts;
  }
  return null;
}

/** From a parsed record, not from the bytes as `parseCwd` does: a tool result with a `timestamp`
 * of its own can stand after the one of the record. -> See: doc/main/cli/read-path.md */
function parseLastTimestamp(text: string): string | null {
  for (const line of linesFromEnd(text)) {
    const ts = parseEntryTimestamp(line);
    if (ts) return ts;
  }
  return null;
}

function parseLastClaudeTokens(text: string): number | null {
  for (const line of linesFromEnd(text)) {
    if (!line.includes('"usage"')) continue;
    try {
      const o = JSON.parse(line) as { message?: { usage?: Record<string, unknown> }; usage?: Record<string, unknown> };
      const u = o.message?.usage ?? o.usage;
      if (!u || typeof u["output_tokens"] !== "number") continue;
      const n = (k: string): number => (typeof u[k] === "number" ? (u[k] as number) : 0);
      const total =
        n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens") + n("output_tokens");
      return total > 0 ? total : null;
    } catch { continue; }
  }
  return null;
}

function parseLastCodexTokens(text: string): number | null {
  for (const line of linesFromEnd(text)) {
    if (!line.includes("last_token_usage")) continue;
    try {
      const o = JSON.parse(line) as { payload?: { info?: { last_token_usage?: { total_tokens?: unknown } } } };
      const t = o.payload?.info?.last_token_usage?.total_tokens;
      if (typeof t === "number") return t > 0 ? t : null;
    } catch { continue; }
  }
  return null;
}

const codexLogTokens = keptPerLog(async (path, size) => {
  const length = Math.min(size, TAIL_BYTES);
  return parseLastCodexTokens(await readSlice(path, size - length, length));
});

async function codexRolloutTokens(rolloutPath: string | null): Promise<number | null> {
  if (!rolloutPath) return null;
  try {
    return await codexLogTokens(rolloutPath, await stat(rolloutPath));
  } catch { return null; }
}

interface ClaudeIndexEntry {
  sessionId: string;
  summary?: string;
  gitBranch?: string;
  created?: string;
  modified?: string;
  isSidechain?: boolean;
}

function claudeProjectsRoot(): string {
  return join(userHome(), ".claude", "projects");
}

function descendantPrefix(projectPath: string): string {
  return projectPath.endsWith(sep) ? projectPath : projectPath + sep;
}

function claudeProjectDir(projectPath: string): string {
  return join(claudeProjectsRoot(), encodeClaudeCwd(projectPath));
}

const CWD_FIELD = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

/** From the bytes, because one record can be larger than the slice. The LAST match is the field
 * of the record: no content comes after it. This holds for `cwd` only. -> See:
 * doc/main/cli/read-path.md */
function parseCwd(text: string): string | null {
  let last: string | null = null;
  CWD_FIELD.lastIndex = 0;
  for (let m = CWD_FIELD.exec(text); m !== null; m = CWD_FIELD.exec(text)) last = m[1] ?? null;
  if (last === null) return null;
  try {
    const decoded = JSON.parse(`"${last}"`);
    return typeof decoded === "string" && decoded ? decoded : null;
  } catch { return null; }
}

async function loadClaudeIndex(projectDir: string): Promise<Map<string, ClaudeIndexEntry>> {
  const map = new Map<string, ClaudeIndexEntry>();
  let raw: string;
  try {
    raw = await readFile(join(projectDir, "sessions-index.json"), "utf-8");
  } catch { return map; }
  try {
    const data = JSON.parse(raw);
    const entries = Array.isArray(data) ? data : Array.isArray(data?.entries) ? data.entries : [];
    for (const entry of entries) {
      if (entry.sessionId) map.set(entry.sessionId, entry);
    }
  } catch { /* the index only adds to the rows */ }
  return map;
}

interface ClaudeTail {
  sessionId: string;
  path: string;
  log: LogStamp;
  entry: ClaudeIndexEntry | undefined;
  birthtime: string;
  updatedAt: string;
  title: string | null;
  tokens: number | null;
  cwd: string;
}

/** Null without a cwd: the folder name can stand for two paths, so it cannot tell the project.
 * Such a log never had a turn. */
const claudeLogEnd = keptPerLog(async (path, size) => {
  const tailLength = Math.min(size, TAIL_BYTES);
  const tail = await readSlice(path, size - tailLength, tailLength);
  if (!tail) return null;
  let lastAt = parseLastTimestamp(tail);
  let cwd = parseCwd(tail);
  if ((lastAt === null || cwd === null) && size > TAIL_BYTES) {
    const head = await readSlice(path, 0, HEAD_BYTES);
    lastAt ??= parseLastTimestamp(head);
    cwd ??= parseCwd(head);
  }
  return cwd === null ? null : { cwd, lastAt, title: parseLastTitle(tail), tokens: parseLastClaudeTokens(tail) };
});

const claudeLogStart = keptPerLog(async (path, size) => {
  const head = await readSlice(path, 0, Math.min(HEAD_BYTES, size));
  return head ? { title: parseLastTitle(head), firstAt: parseFirstTimestamp(head) } : null;
});

const claudeLogPrompt = keptPerLog((path) => claudeLogLabel(path, undefined, LABEL_BYTES));

async function claudeTail(
  dir: string,
  file: string,
  index: Map<string, ClaudeIndexEntry>,
): Promise<ClaudeTail | null> {
  const sessionId = file.replace(/\.jsonl$/, "");
  const entry = index.get(sessionId);
  if (entry?.isSidechain) return null;

  const path = join(dir, file);
  let log;
  try {
    log = await stat(path);
  } catch { return null; }
  const end = await claudeLogEnd(path, log);
  if (!end) return null;

  return {
    sessionId,
    path,
    log: { size: log.size, mtimeMs: log.mtimeMs },
    entry,
    birthtime: (log.birthtime ?? log.ctime).toISOString(),
    updatedAt: entry?.modified || end.lastAt || log.mtime.toISOString(),
    title: end.title,
    tokens: end.tokens,
    cwd: end.cwd,
  };
}

async function claudeRow({ sessionId, path, log, entry, birthtime, updatedAt, title, tokens, cwd }: ClaudeTail): Promise<HistorySession> {
  const start = await claudeLogStart(path, log);
  return {
    sessionId,
    provider: "claude",
    title: title ?? start?.title ?? null,
    summary: clampLabel(entry?.summary ?? "") || await claudeLogPrompt(path, log) || "(no prompt)",
    created: entry?.created || start?.firstAt || birthtime,
    updatedAt,
    tokens,
    gitBranch: entry?.gitBranch ?? null,
    cwd,
  };
}

interface ClaudeLogDir {
  dir: string;
  files: string[];
  index: Map<string, ClaudeIndexEntry>;
}

async function claudeLogDir(dir: string): Promise<ClaudeLogDir | null> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl"));
  } catch { return null; }
  if (files.length === 0) return null;
  return { dir, files, index: await loadClaudeIndex(dir) };
}

/** More folders than needed: the encoding has no inverse, so `<project>-backups` matches too, and
 * the cwd of each log decides. The disk cannot tell: a merged worktree is gone, but
 * its history stays. */
async function claudeProjectDirs(projectPath: string): Promise<string[]> {
  const own = claudeProjectDir(projectPath);
  let names: string[];
  try {
    names = await readdir(claudeProjectsRoot());
  } catch { return [own]; }

  const prefix = encodeClaudeCwd(descendantPrefix(projectPath));
  return [...new Set([own, ...names.filter((n) => n.startsWith(prefix)).map((n) => join(claudeProjectsRoot(), n))])];
}

/** A thread that was resumed in a second folder has two logs. The path decides between equal
 * times, so that the order of the read does not count. */
function newestPerSession(tails: ClaudeTail[]): ClaudeTail[] {
  const best = new Map<string, ClaudeTail>();
  for (const tail of tails) {
    const prev = best.get(tail.sessionId);
    if (!prev) {
      best.set(tail.sessionId, tail);
      continue;
    }
    const rank = updatedAtRank(tail.updatedAt);
    const prevRank = updatedAtRank(prev.updatedAt);
    if (rank > prevRank || (rank === prevRank && tail.path < prev.path)) best.set(tail.sessionId, tail);
  }
  return [...best.values()];
}

async function claudeList(rawProjectPath: string, cap: number): Promise<HistorySession[]> {
  const projectPath = normalizeProjectPath(rawProjectPath);
  const dirs = (await chunked(await claudeProjectDirs(projectPath), claudeLogDir))
    .filter((d): d is ClaudeLogDir => d !== null);

  // One cap over all folders: with one for each, a busy worktree would push the sessions of the
  // project out.
  const logs = dirs.flatMap((d) => d.files.map((file) => ({ d, file })));
  const tails = await chunked(logs, ({ d, file }) => claudeTail(d.dir, file, d.index));
  const window = newestPerSession(
    tails.filter((t): t is ClaudeTail => t !== null && isPathDescendantOrEqual(t.cwd, projectPath)),
  )
    .sort(byUpdatedAtThenSessionId)
    .slice(0, cap);

  return chunked(window, claudeRow);
}

function epochToISO(epoch: number): string {
  const ms = epoch < 1e12 ? epoch * 1000 : epoch;
  return new Date(ms).toISOString();
}

async function loadCodexThreadNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let content: string;
  try {
    content = await readFile(join(userHome(), ".codex", "session_index.jsonl"), "utf-8");
  } catch { return map; }

  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += INDEX_LINES_PER_CHUNK) {
    for (const line of lines.slice(i, i + INDEX_LINES_PER_CHUNK)) {
      if (!line.includes("thread_name")) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.id && entry.thread_name) map.set(entry.id, entry.thread_name);
      } catch { continue; }
    }
    if (i + INDEX_LINES_PER_CHUNK < lines.length) await yieldLoop();
  }
  return map;
}

async function codexList(projectPath: string, cap: number): Promise<HistorySession[]> {
  const rows = codexThreadWindow(normalizeProjectPath(projectPath), cap);
  if (rows.length === 0) return [];

  const threadNames = await loadCodexThreadNames();

  return chunked(rows, async (row) => ({
    sessionId: row.id,
    provider: "codex",
    title: threadNames.get(row.id) ?? null,
    summary: firstMeaningfulMessage([row.first_user_message ?? ""]) ?? "(no prompt)",
    created: epochToISO(row.created_at),
    updatedAt: epochToISO(row.updated_at),
    tokens: await codexRolloutTokens(row.rollout_path),
    gitBranch: row.git_branch ?? null,
    cwd: row.cwd,
  }));
}

/** Not `getProvider(id)`: that registry reaches tmux, which no exported module may. A Map,
 * because an object also has the keys `toString` and `constructor`. */
const HISTORY_PROVIDERS = new Map<string, ProviderHistoryReader>([
  ["claude", claudeList],
  ["codex", codexList],
]);

export function historyReaderForProvider(provider: string): ProviderHistoryReader | null {
  return HISTORY_PROVIDERS.get(provider) ?? null;
}

/** Never NaN: it is not equal to itself, and the sort would have no fixed order. */
function updatedAtRank(updatedAt: string): number {
  const t = new Date(updatedAt).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** By id for equal times, or the window could have another row on each call. Each provider caps
 * with this same function. */
function byUpdatedAtThenSessionId(
  a: { updatedAt: string; sessionId: string },
  b: { updatedAt: string; sessionId: string },
): number {
  const at = updatedAtRank(a.updatedAt);
  const bt = updatedAtRank(b.updatedAt);
  if (at !== bt) return bt - at;
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
}

/** `since` before the limit, or it would cost rows. The origins are read only for the rows that
 * stay. */
export async function finalizeHistory(
  rows: HistorySession[],
  liveSessions: readonly HistoryLiveSession[],
  options: { limit?: number; since?: Date } = {},
): Promise<HistoryWindow> {
  const limit = options.limit ?? DEFAULT_HISTORY_LIMIT;
  const cutoff = options.since?.getTime();
  const sorted = [...rows].sort(byUpdatedAtThenSessionId);
  const matching = cutoff === undefined
    ? sorted
    : sorted.filter((row) => new Date(row.updatedAt).getTime() >= cutoff);
  const windowRows = matching.slice(0, limit);

  const liveBySessionId = new Map<string, HistoryLiveSession>();
  for (const s of liveSessions) {
    if (isResolvedSessionId(s.sessionId)) liveBySessionId.set(s.sessionId, s);
  }

  const durable = await readOrigins(
    windowRows
      .filter((row) => {
        const live = liveBySessionId.get(row.sessionId);
        return !(live && !live.resumedFrom && live.spawnedBy);
      })
      .map((row) => row.sessionId),
  );

  const enriched = windowRows.map((row) => {
    const live = liveBySessionId.get(row.sessionId);
    const handle = live?.handle ?? null;
    const liveOrigin = live && !live.resumedFrom && live.spawnedBy
      ? { spawnedBy: live.spawnedBy, parentSession: live.parentSession ?? null }
      : null;
    const origin = liveOrigin ?? durable.get(row.sessionId) ?? null;
    return {
      ...row,
      live: handle !== null,
      liveSessionName: handle,
      spawnedBy: origin?.spawnedBy ?? null,
      parentSession: origin?.parentSession ?? null,
    };
  });

  return {
    rows: enriched,
    returned: enriched.length,
    truncated: matching.length > limit,
    oldestUpdatedAt: enriched.at(-1)?.updatedAt ?? null,
  };
}

export async function readProjectHistory(
  projectPath: string,
  liveSessions: readonly HistoryLiveSession[],
  options: { limit?: number; since?: Date } = {},
): Promise<Result<HistoryWindow>> {
  try {
    const cap = (options.limit ?? DEFAULT_HISTORY_LIMIT) + 1;
    const perProvider = await Promise.all(
      [...HISTORY_PROVIDERS.values()].map((read) => read(projectPath, cap)),
    );
    return ok(await finalizeHistory(perProvider.flat(), liveSessions, options));
  } catch (e) {
    return toErr(e);
  }
}
