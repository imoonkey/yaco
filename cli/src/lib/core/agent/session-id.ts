import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { basename, join } from "path";
import { homedir } from "os";
import { DatabaseSync } from "node:sqlite";

interface ClaudeSessionFile {
  pid: number;
  sessionId: string;
}

function scanClaudeSessions(pid: number): string {
  const dir = join(homedir(), ".claude", "sessions");
  if (!existsSync(dir)) return "";

  const directPath = join(dir, `${pid}.json`);
  if (existsSync(directPath)) {
    try {
      const data: ClaudeSessionFile = JSON.parse(readFileSync(directPath, "utf-8"));
      if (data.sessionId) return data.sessionId;
    } catch {
      // fall through to scan
    }
  }

  try {
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".json")) continue;
      try {
        const data: ClaudeSessionFile = JSON.parse(readFileSync(join(dir, file), "utf-8"));
        if (data.pid === pid && data.sessionId) return data.sessionId;
      } catch {
        continue;
      }
    }
  } catch {
    // dir read failed
  }
  return "";
}

const MAX_THREAD_STARTUP_SEC = 60; // As MAX_ROLLOUT_DELAY_MS.

function queryCodexThreadId(cwd: string, sessionCreatedMs?: number): string {
  const dbPath = join(homedir(), ".codex", "state_5.sqlite");
  if (!existsSync(dbPath)) return "";

  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      if (sessionCreatedMs) {
        const lowerBound = Math.floor((sessionCreatedMs - 1000) / 1000);
        const upperBound = Math.ceil(sessionCreatedMs / 1000) + MAX_THREAD_STARTUP_SEC;
        const row = db
          .prepare(
            // `id` too, because two threads often start in the same second.
            `SELECT id FROM threads
               WHERE cwd = ? AND created_at > ? AND created_at < ?
               ORDER BY created_at ASC, id ASC LIMIT 1`,
          )
          .get(cwd, lowerBound, upperBound) as { id: string } | undefined;
        return row?.id ?? "";
      }
      const row = db
        .prepare(
          `SELECT id FROM threads WHERE cwd = ?
           ORDER BY created_at DESC, id ASC LIMIT 1`,
        )
        .get(cwd) as { id: string } | undefined;
      return row?.id ?? "";
    } finally {
      db.close();
    }
  } catch {
    return "";
  }
}

const ROLLOUT_RE = /^rollout-\d{4}-\d{2}-\d{2}T[\w-]+-([0-9a-f-]{36})\.jsonl$/;
const MAX_ROLLOUT_DELAY_MS = 60_000;
const MAX_ROLLOUT_CLOCK_SKEW_MS = 1_000;

/** For a thread that the DB does not have. The path decides between two files of the same
 * birthtime, so that the result does not depend on the order of the directory. */
function scanCodexRollouts(sessionCreatedMs: number): string {
  const sessionsRoot = join(homedir(), ".codex", "sessions");
  if (!existsSync(sessionsRoot)) return "";

  const isDir = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  const newestDirs = (dir: string, count: number): string[] =>
    readdirSync(dir).map((name) => join(dir, name)).filter(isDir).sort().slice(-count);

  let bestPath = "";
  let bestId = "";
  let bestDelay = MAX_ROLLOUT_DELAY_MS + 1;

  try {
    const days = newestDirs(sessionsRoot, 1).flatMap((year) => newestDirs(year, 1)).flatMap((month) => newestDirs(month, 7));
    for (const filePath of days.flatMap((day) => readdirSync(day).map((file) => join(day, file)))) {
      const id = ROLLOUT_RE.exec(basename(filePath))?.[1];
      const birthtimeMs = id && statSync(filePath, { throwIfNoEntry: false })?.birthtimeMs;
      if (!birthtimeMs) continue;
      const delayMs = birthtimeMs - sessionCreatedMs;
      if (delayMs < -MAX_ROLLOUT_CLOCK_SKEW_MS || delayMs > MAX_ROLLOUT_DELAY_MS) continue;
      if (delayMs < bestDelay || (delayMs === bestDelay && filePath < bestPath)) {
        [bestDelay, bestId, bestPath] = [delayMs, id, filePath];
      }
    }
  } catch { /* ignore */ }

  return bestId;
}

export interface SessionIdResult {
  sessionId: string;
}

export function resolveSessionId(pid: number, provider: string, sessionCreatedMs?: number, sessionPath?: string): SessionIdResult | null {
  if (provider === "claude") {
    if (pid <= 0) return null;
    const id = scanClaudeSessions(pid);
    return id ? { sessionId: id } : null;
  }
  if (provider === "codex") {
    // The birthtime has milliseconds, so sessions that start together stay apart. The DB below has
    // seconds.
    if (sessionCreatedMs) {
      const id = scanCodexRollouts(sessionCreatedMs);
      if (id) return { sessionId: id };
    }
    if (sessionPath) {
      const id = queryCodexThreadId(sessionPath, sessionCreatedMs);
      if (id) return { sessionId: id };
    }
  }
  return null;
}
