import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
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

  // The PID can be another one than that of the file name. Sorted, so that the same file always
  // wins.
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

/** With `sessionCreatedMs` only a thread of that time counts: another session in the same folder
 * has its own. */
function queryCodexThreadId(cwd: string, sessionCreatedMs?: number): string {
  const dbPath = join(homedir(), ".codex", "state_5.sqlite");
  if (!existsSync(dbPath)) return "";

  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      if (sessionCreatedMs) {
        // `created_at` is in seconds.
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

export interface RolloutMatch {
  threadId: string;
  summary: string;
}

function readRolloutSummary(path: string): string {
  try {
    const content = readFileSync(path, "utf-8");
    for (const line of content.split("\n").slice(0, 30)) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type === "event_msg" && entry.payload?.type === "user_message") {
          const msg = entry.payload.message;
          if (typeof msg === "string" && msg.trim()) return msg.replace(/\s+/g, " ").trim();
        }
      } catch { continue; }
    }
  } catch { /* ignore */ }
  return "";
}

/** For a thread that the DB does not have. The path decides between two files of the same
 * birthtime, so that the result does not depend on the order of the directory. */
function scanCodexRollouts(sessionCreatedMs: number): RolloutMatch | null {
  const sessionsRoot = join(homedir(), ".codex", "sessions");
  if (!existsSync(sessionsRoot)) return null;

  const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

  let bestPath = "";
  let bestId = "";
  let bestDelay = MAX_ROLLOUT_DELAY_MS + 1;

  try {
    for (const year of readdirSync(sessionsRoot).filter(f => isDir(join(sessionsRoot, f))).sort().slice(-1)) {
      const yearDir = join(sessionsRoot, year);
      for (const month of readdirSync(yearDir).filter(f => isDir(join(yearDir, f))).sort().slice(-1)) {
        const monthDir = join(yearDir, month);
        for (const day of readdirSync(monthDir).filter(f => isDir(join(monthDir, f))).sort().slice(-7)) {
          const dayDir = join(monthDir, day);
          for (const file of readdirSync(dayDir).sort()) {
            const m = file.match(ROLLOUT_RE);
            if (!m) continue;
            try {
              const filePath = join(dayDir, file);
              const birthtimeMs = statSync(filePath).birthtimeMs;
              const delayMs = birthtimeMs - sessionCreatedMs;
              if (delayMs < -MAX_ROLLOUT_CLOCK_SKEW_MS || delayMs > MAX_ROLLOUT_DELAY_MS) {
                continue;
              }
              if (delayMs < bestDelay || (delayMs === bestDelay && filePath < bestPath)) {
                bestDelay = delayMs;
                bestId = m[1]!;
                bestPath = filePath;
              }
            } catch { continue; }
          }
        }
      }
    }
  } catch { /* ignore */ }

  if (!bestId) return null;
  return { threadId: bestId, summary: readRolloutSummary(bestPath) };
}

export interface SessionIdResult {
  sessionId: string;
  summary?: string;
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
      const match = scanCodexRollouts(sessionCreatedMs);
      if (match) return { sessionId: match.threadId, summary: match.summary };
    }
    if (sessionPath) {
      const id = queryCodexThreadId(sessionPath, sessionCreatedMs);
      if (id) return { sessionId: id };
    }
  }
  return null;
}
