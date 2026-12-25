/** -> See: `doc/main/cli/providers.md#project-move` */

import { DatabaseSync } from "node:sqlite";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { CliError, ErrCode } from "../../errors.ts";
import { encodeClaudeCwd } from "../../project/encode.ts";
import { normalizePath } from "../../paths/project-registry.ts";
import { translatePath } from "../../project/match.ts";
import { isPidAlive } from "../../task/lock.ts";
import { isResolvedSessionId } from "../model.ts";
import { readStates } from "../session-state.ts";
import { replaceFile } from "../../replace-file.ts";
import { userHome } from "./provider-home.ts";
import type {
  ProjectMoveInputs,
  ProviderMoveCounts,
  ProviderMovePlan,
  ProviderProjectMove,
} from "./types.ts";

export interface ClaudeProjectPlanItem {
  oldDir: string;
  newDir: string;
  oldCwd: string;
  newCwd: string;
  files: string[];
  merge: boolean;
}

export interface CodexSessionPlanItem {
  file: string;
  oldCwd: string;
  newCwd: string;
}

export interface CodexConfigPlanItem {
  file: string;
  oldHeader: string;
  newHeader: string;
}

export interface CodexThreadsPlanItem {
  dbPath: string;
  ids: string[];
  oldCwd: string;
  newCwd: string;
}

interface MovedPath {
  oldPath: string;
  newPath: string;
}

export interface ClaudeMovePayload extends MovedPath {
  items: ClaudeProjectPlanItem[];
}

export interface CodexMovePayload extends MovedPath {
  sessions: CodexSessionPlanItem[];
  config: CodexConfigPlanItem[];
  threads: CodexThreadsPlanItem[];
}

function providerHome(inputs: ProjectMoveInputs, id: string, dir: string): string {
  return inputs.providerHomeOverrides?.[id] ?? join(userHome(), dir);
}

function safeReaddir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

const READ_BYTES = 64 * 1024;
const CWD_KEY = '"cwd":"';
const CWD_FIELD = /"cwd":"([^"\\]*(?:\\.[^"\\]*)*)"/;

/** Reads no more of the file than the first `cwd` takes: a log can be larger than the longest
 * string. */
function readFirstCwd(file: string): string | null {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(READ_BYTES);
    let text = "";
    for (let n = 0; (n = readSync(fd, buffer, 0, READ_BYTES, null)) > 0; ) {
      text += decoder.write(buffer.subarray(0, n));
      const literal = CWD_FIELD.exec(text)?.[1];
      if (literal !== undefined) return JSON.parse(`"${literal}"`);
      const start = text.lastIndexOf(CWD_KEY);
      text = text.slice(start === -1 ? 1 - CWD_KEY.length : start);
    }
  } catch { /* fall through */ } finally {
    closeSync(fd);
  }
  return null;
}

function movedPath({ oldPath, newPath }: ProjectMoveInputs): MovedPath {
  return { oldPath: normalizePath(oldPath), newPath: normalizePath(newPath) };
}

function jsonEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

const BLOCK_BYTES = 16 * 1024 * 1024;

function* lineBlocks(file: string): Generator<string> {
  const fd = openSync(file, "r");
  try {
    let line: Buffer[] = [];
    for (;;) {
      const buffer = Buffer.allocUnsafe(BLOCK_BYTES);
      const block = buffer.subarray(0, readSync(fd, buffer, 0, BLOCK_BYTES, null));
      if (block.length === 0) break;
      const end = block.lastIndexOf("\n") + 1;
      if (end > 0) {
        yield Buffer.concat([...line, block.subarray(0, end)]).toString("utf-8");
        line = [];
      }
      line.push(block.subarray(end));
    }
    yield Buffer.concat(line).toString("utf-8");
  } finally {
    closeSync(fd);
  }
}

const stopped = (what: string, e: unknown) =>
  new CliError(ErrCode.IO, `${what}: ${(e as Error).message}. Correct this and run the same command again: it goes on with the rest`);

/** The agent can work in more than one folder, and history finds a log by the last one that it
 * names. The mtime stays, because it gives the order of the logs of one session; an older last
 * `timestamp` wins, because `cp` and `rsync` change the mtime. */
function rewriteCwdInJsonl(file: string, { oldPath, newPath }: MovedPath): void {
  const { mode, mtime } = statSync(file);
  const oldKey = CWD_KEY + jsonEscape(oldPath);
  const newKey = CWD_KEY + jsonEscape(newPath);
  const tmp = `${file}.${process.pid}.tmp`;
  let changed = false;
  let latest: Date | null = null;
  try {
    const out = openSync(tmp, "w", mode);
    try {
      for (const text of lineBlocks(file)) {
        // One pass, because each path can contain the other.
        const [head, ...tails] = text.split(oldKey);
        const next = head + tails.map((tail) => (/^["/]/.test(tail) ? newKey : oldKey) + tail).join("");
        writeFileSync(out, next);
        changed ||= next !== text;
        const last = maxJsonlTimestamp(text);
        if (last !== null && (latest === null || last > latest)) latest = last;
      }
    } finally {
      closeSync(out);
    }
    if (changed) renameSync(tmp, file);
  } catch (e) {
    throw stopped(`cannot rewrite ${file}`, e);
  } finally {
    rmSync(tmp, { force: true });
  }
  if (!changed) return;
  const time = latest !== null && latest < mtime ? latest : mtime;
  try { utimesSync(file, time, time); } catch { /* best-effort */ }
}

function maxJsonlTimestamp(raw: string): Date | null {
  let best: number | null = null;
  let start = 0;
  while (start < raw.length) {
    const nl = raw.indexOf("\n", start);
    const end = nl === -1 ? raw.length : nl;
    const line = raw.slice(start, end);
    start = nl === -1 ? raw.length : nl + 1;
    if (!line.includes('"timestamp"')) continue;
    const m = /"timestamp"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(line);
    if (!m) continue;
    const t = Date.parse(m[1]!);
    if (Number.isNaN(t)) continue;
    if (best === null || t > best) best = t;
  }
  return best === null ? null : new Date(best);
}

/** Sorted as paths: the entry `rollout-a` comes before `rollout-a.jsonl`, but its files come
 * after it. */
function rolloutFiles(root: string): string[] {
  const files: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of safeReaddir(dir)) {
      const abs = join(dir, entry);
      let stats: ReturnType<typeof statSync>;
      try { stats = statSync(abs); } catch { continue; }
      if (stats.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (entry.startsWith("rollout-") && entry.endsWith(".jsonl")) {
        files.push(abs);
      }
    }
  }
  return files.sort();
}

function firstCwd(dir: string, files: string[]): string | null {
  for (const file of files) {
    const cwd = readFirstCwd(join(dir, file));
    if (cwd !== null) return cwd;
  }
  return null;
}

function movedCwd(dir: string, entry: string, files: string[], inputs: ProjectMoveInputs): { oldCwd: string; newCwd: string } | null {
  const { oldPath, newPath, mode } = inputs;
  const next = (cwd: string) => {
    const moved = translatePath(cwd, oldPath, newPath, mode);
    return moved === cwd ? null : moved;
  };
  const cwd = firstCwd(dir, files);
  if (cwd === null) return null;
  const newCwd = next(cwd);
  if (newCwd !== null) return { oldCwd: cwd, newCwd };
  // A move that stopped in the middle: the first log has the new folder, and the name is the old one.
  const oldCwd = translatePath(cwd, newPath, oldPath, mode);
  if (oldCwd === null || oldCwd === cwd || encodeClaudeCwd(oldCwd) !== entry) return null;
  const isLeft = (file: string) => {
    const other = readFirstCwd(join(dir, file));
    return other !== null && next(other) !== null;
  };
  return encodeClaudeCwd(cwd) !== entry || files.some(isLeft) ? { oldCwd, newCwd: cwd } : null;
}

function planClaudeProjects(inputs: ProjectMoveInputs): ClaudeProjectPlanItem[] {
  const root = join(providerHome(inputs, "claude", ".claude"), "projects");
  if (!existsSync(root)) return [];
  const oldNorm = normalizePath(inputs.oldPath);
  const items: ClaudeProjectPlanItem[] = [];

  const encodedOld = encodeClaudeCwd(oldNorm);

  for (const entry of safeReaddir(root)) {
    if (inputs.mode === "exact" && entry !== encodedOld) continue;
    if (inputs.mode === "prefix" && !entry.startsWith(encodedOld)) continue;

    const dir = join(root, entry);
    let isDir = false;
    try { isDir = statSync(dir).isDirectory(); } catch { /* skip */ }
    if (!isDir) continue;

    // The encoding of a folder name loses information, so only the `cwd` in a log tells the folder.
    const files = safeReaddir(dir).filter((f) => f.endsWith(".jsonl"));
    if (files.length === 0) continue;
    const cwds = movedCwd(dir, entry, files, inputs);
    if (cwds === null) continue;

    const newDir = join(root, encodeClaudeCwd(cwds.newCwd));
    items.push({ oldDir: dir, newDir, ...cwds, files, merge: newDir !== dir && existsSync(newDir) });
  }
  return items;
}

/** The logs first and the folder last, so that a second run finds what is left. Two paths can give
 * the same folder name (`my_app`, `my-app`). */
function moveClaudeProjectDir({ oldDir, newDir, files }: ClaudeProjectPlanItem, moved: MovedPath): void {
  const isSame = oldDir === newDir;
  for (const file of files) {
    if (isSame || !existsSync(join(newDir, file))) rewriteCwdInJsonl(join(oldDir, file), moved);
  }
  if (isSame) return;
  if (!existsSync(newDir)) return renameSync(oldDir, newDir);
  const kept = moveEntries(oldDir, newDir);
  if (kept.length > 0) console.error(`Warning: the new folder has these already, so the old ones stay: ${kept.join(", ")}`);
}

/** Gives the files that stay, because the target has one with that name. */
function moveEntries(from: string, to: string): string[] {
  // The logs last: without one, a second run does not find the folder.
  const isLog = (entry: string) => Number(entry.endsWith(".jsonl"));
  const kept = readdirSync(from).sort((a, b) => isLog(a) - isLog(b) || (a < b ? -1 : 1)).flatMap((entry) => {
    const [src, dst] = [join(from, entry), join(to, entry)];
    if (!existsSync(dst)) {
      try {
        renameSync(src, dst);
      } catch (e) {
        throw stopped(`cannot move ${src}`, e);
      }
      return [];
    }
    return statSync(src).isDirectory() && statSync(dst).isDirectory() ? moveEntries(src, dst) : [src];
  });
  if (kept.length === 0) rmdirSync(from);
  return kept;
}

export function claudeProjectMove(): ProviderProjectMove {
  return {
    countRows: [{ key: "claudeProjects", label: "~/.claude/projects" }],

    plan(inputs: ProjectMoveInputs): ProviderMovePlan | null {
      const items = planClaudeProjects(inputs);
      if (items.length === 0) return null;
      return {
        provider: "claude",
        label: "Claude",
        counts: { claudeProjects: items.length },
        payload: { ...movedPath(inputs), items } satisfies ClaudeMovePayload,
      };
    },

    apply(plan: ProviderMovePlan): ProviderMoveCounts {
      const { items, ...moved } = plan.payload as ClaudeMovePayload;
      for (const item of items) moveClaudeProjectDir(item, moved);
      return { claudeProjects: items.length };
    },

    renderText(plan: ProviderMovePlan): readonly string[] {
      const { items } = plan.payload as ClaudeMovePayload;
      if (items.length === 0) return [];
      const lines = ["~/.claude/projects:"];
      for (const c of items) {
        const tag = c.merge ? " (merge into existing target)" : "";
        lines.push(`  ${c.oldDir}`);
        lines.push(`    -> ${c.newDir}${tag}`);
        lines.push(`       cwd ${c.oldCwd} -> ${c.newCwd}  [${c.files.length} jsonl file(s)]`);
      }
      lines.push("");
      return lines;
    },
  };
}

function planCodexSessions(inputs: ProjectMoveInputs): CodexSessionPlanItem[] {
  const root = join(providerHome(inputs, "codex", ".codex"), "sessions");
  if (!existsSync(root)) return [];
  const items: CodexSessionPlanItem[] = [];
  for (const file of rolloutFiles(root)) {
    const cwd = readFirstCwd(file);
    if (cwd === null) continue;
    const next = translatePath(cwd, inputs.oldPath, inputs.newPath, inputs.mode);
    if (next === null || next === cwd) continue;
    items.push({ file, oldCwd: cwd, newCwd: next });
  }
  return items;
}

function planCodexConfig(inputs: ProjectMoveInputs): CodexConfigPlanItem[] {
  const file = join(providerHome(inputs, "codex", ".codex"), "config.toml");
  if (!existsSync(file)) return [];
  let raw: string;
  try { raw = readFileSync(file, "utf-8"); } catch { return []; }

  const items: CodexConfigPlanItem[] = [];
  const seen = new Set<string>();
  const re = /^\[projects\."([^"]+)"\]/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const candidate = match[1]!;
    const next = translatePath(candidate, inputs.oldPath, inputs.newPath, inputs.mode);
    if (next === null || next === candidate) continue;
    const oldHeader = `[projects."${candidate}"]`;
    const newHeader = `[projects."${next}"]`;
    const key = `${oldHeader} ${newHeader}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ file, oldHeader, newHeader });
  }
  return items;
}

function planCodexThreads(inputs: ProjectMoveInputs): CodexThreadsPlanItem[] {
  const dbPath = join(providerHome(inputs, "codex", ".codex"), "state_5.sqlite");
  if (!existsSync(dbPath)) return [];

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return [];
  }

  try {
    if (!hasThreadsTable(db)) return [];

    const oldNorm = normalizePath(inputs.oldPath);
    const newNorm = normalizePath(inputs.newPath);

    const buckets = new Map<string, { oldCwd: string; newCwd: string; ids: string[] }>();
    const pushHit = (id: string, oldCwd: string, newCwd: string): void => {
      const key = `${oldCwd} ${newCwd}`;
      const bucket = buckets.get(key) ?? { oldCwd, newCwd, ids: [] };
      bucket.ids.push(id);
      buckets.set(key, bucket);
    };

    const cwdRows = inputs.mode === "exact"
      ? db.prepare("SELECT id, cwd FROM threads WHERE cwd = ? ORDER BY id ASC").all(oldNorm) as Array<{ id: string; cwd: string }>
      : db.prepare("SELECT id, cwd FROM threads WHERE cwd = ? OR cwd LIKE ? ORDER BY id ASC")
          .all(oldNorm, `${oldNorm}/%`) as Array<{ id: string; cwd: string }>;
    for (const row of cwdRows) {
      const next = translatePath(row.cwd, inputs.oldPath, inputs.newPath, inputs.mode);
      if (next === null || next === row.cwd) continue;
      pushHit(row.id, row.cwd, next);
    }

    if (hasColumn(db, "threads", "agent_path")) {
      const apRows = inputs.mode === "exact"
        ? db.prepare("SELECT id, agent_path FROM threads WHERE agent_path = ? ORDER BY id ASC").all(oldNorm) as Array<{ id: string; agent_path: string | null }>
        : db.prepare("SELECT id, agent_path FROM threads WHERE agent_path = ? OR agent_path LIKE ? ORDER BY id ASC")
            .all(oldNorm, `${oldNorm}/%`) as Array<{ id: string; agent_path: string | null }>;
      for (const row of apRows) {
        if (typeof row.agent_path !== "string") continue;
        const next = translatePath(row.agent_path, inputs.oldPath, inputs.newPath, inputs.mode);
        if (next === null || next === row.agent_path) continue;
        pushHit(row.id, oldNorm, newNorm);
      }
    }

    const items: CodexThreadsPlanItem[] = [];
    for (const bucket of buckets.values()) {
      const ids = [...new Set(bucket.ids)].sort();
      items.push({ dbPath, ids, oldCwd: bucket.oldCwd, newCwd: bucket.newCwd });
    }
    return items.sort((a, b) => (a.oldCwd < b.oldCwd ? -1 : a.oldCwd > b.oldCwd ? 1 : 0));
  } finally {
    try { db.close(); } catch { /* best-effort */ }
  }
}

function hasThreadsTable(db: DatabaseSync): boolean {
  try {
    // A miss is `undefined`, not `null`.
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'threads'",
    ).get();
    return row !== undefined;
  } catch {
    return false;
  }
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return rows.some((r) => r.name === column);
  } catch {
    return false;
  }
}

function withoutTable(lines: string[], header: string): string[] {
  const start = lines.findIndex((line) => line.startsWith(header));
  if (start === -1) return lines;
  const next = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
  const end = next === -1 ? lines.length : next;
  const text = lines.slice(start + 1, end);
  // A comment above the next table belongs to that one.
  const note = text.slice(text.findLastIndex((line) => !/^\s*(#|$)/.test(line)) + 1);
  const firstNote = note.findIndex((line) => line.trim() !== "");
  return [...lines.slice(0, start), ...(firstNote === -1 ? [] : note.slice(firstNote)), ...lines.slice(end)];
}

function rewriteCodexConfig(file: string, items: CodexConfigPlanItem[]): void {
  let raw = readFileSync(file, "utf-8");
  for (const { oldHeader, newHeader } of items) {
    // Codex refuses a file with the same table twice. The one of the new folder is newer.
    const lines = raw.split("\n");
    raw = lines.some((line) => line.startsWith(newHeader))
      ? withoutTable(lines, oldHeader).join("\n")
      : raw.split(oldHeader).join(newHeader);
  }
  replaceFile(file, raw);
}

function applyCodexThreads(
  dbPath: string,
  items: CodexThreadsPlanItem[],
): number {
  if (!existsSync(dbPath)) return 0;
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath);
  } catch {
    return 0;
  }
  let updated = 0;
  try {
    const hasAgentPath = hasColumn(db, "threads", "agent_path");
    db.exec("BEGIN");
    try {
      const updateCwd = db.prepare(
        "UPDATE threads SET cwd = ? WHERE id = ? AND cwd = ?",
      );
      const updateAgentPath = hasAgentPath
        ? db.prepare(
            "UPDATE threads SET agent_path = ? WHERE id = ? AND agent_path = ?",
          )
        : null;
      for (const item of items) {
        for (const id of item.ids) {
          const r1 = updateCwd.run(item.newCwd, id, item.oldCwd);
          if ((r1.changes ?? 0) > 0) updated += 1;
          if (updateAgentPath) {
            updateAgentPath.run(item.newCwd, id, item.oldCwd);
          }
        }
      }
      db.exec("COMMIT");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
  } finally {
    try { db.close(); } catch { /* best-effort */ }
  }
  return updated;
}

/** Codex holds its log open, and the move replaces that file: what the session writes after it
 * would be lost. */
function liveWriters(plan: ProviderMovePlan): string[] {
  const { sessions } = plan.payload as CodexMovePayload;
  return readStates()
    .filter(({ provider, status, pid, sessionId }) =>
      provider === "codex" && status !== "crashed" && pid > 0 && isPidAlive(pid) !== false
      && isResolvedSessionId(sessionId) && sessions.some(({ file }) => file.includes(sessionId)))
    .map(({ handle }) => handle);
}

export function codexProjectMove(): ProviderProjectMove {
  return {
    countRows: [
      { key: "codexSessions", label: "~/.codex/sessions" },
      { key: "codexConfig", label: "~/.codex/config" },
      { key: "codexThreads", label: "~/.codex/state_5" },
    ],

    plan(inputs: ProjectMoveInputs): ProviderMovePlan | null {
      const sessions = planCodexSessions(inputs);
      const config = planCodexConfig(inputs);
      const threads = planCodexThreads(inputs);
      if (sessions.length === 0 && config.length === 0 && threads.length === 0) {
        return null;
      }
      return {
        provider: "codex",
        label: "Codex",
        counts: {
          codexSessions: sessions.length,
          codexConfig: config.length,
          codexThreads: threads.reduce((n, t) => n + t.ids.length, 0),
        },
        payload: { ...movedPath(inputs), sessions, config, threads } satisfies CodexMovePayload,
      };
    },

    liveWriters,

    apply(plan: ProviderMovePlan): ProviderMoveCounts {
      const { sessions, config, threads, ...moved } = plan.payload as CodexMovePayload;

      for (const item of sessions) {
        rewriteCwdInJsonl(item.file, moved);
      }

      const configByFile = new Map<string, CodexConfigPlanItem[]>();
      for (const item of config) {
        const arr = configByFile.get(item.file) ?? [];
        arr.push(item);
        configByFile.set(item.file, arr);
      }
      let codexConfig = 0;
      for (const [file, items] of configByFile) {
        rewriteCodexConfig(file, items);
        codexConfig += items.length;
      }

      const threadsByDb = new Map<string, CodexThreadsPlanItem[]>();
      for (const item of threads) {
        const arr = threadsByDb.get(item.dbPath) ?? [];
        arr.push(item);
        threadsByDb.set(item.dbPath, arr);
      }
      let codexThreads = 0;
      for (const [dbPath, items] of threadsByDb) {
        codexThreads += applyCodexThreads(dbPath, items);
      }

      return { codexSessions: sessions.length, codexConfig, codexThreads };
    },

    renderText(plan: ProviderMovePlan): readonly string[] {
      const { sessions, config, threads } = plan.payload as CodexMovePayload;
      const lines: string[] = [];
      if (sessions.length > 0) {
        lines.push("~/.codex/sessions:");
        for (const c of sessions) {
          lines.push(`  ${c.file}`);
          lines.push(`       cwd ${c.oldCwd} -> ${c.newCwd}`);
        }
        lines.push("");
      }
      if (config.length > 0) {
        lines.push("~/.codex/config.toml:");
        for (const c of config) {
          lines.push(`  ${c.oldHeader} -> ${c.newHeader}`);
        }
        lines.push("");
      }
      if (threads.length > 0) {
        lines.push("~/.codex/state_5.sqlite (threads):");
        for (const t of threads) {
          lines.push(`  ${t.dbPath}`);
          lines.push(`       cwd ${t.oldCwd} -> ${t.newCwd}  [${t.ids.length} thread(s)]`);
        }
        lines.push("");
      }
      return lines;
    },
  };
}
