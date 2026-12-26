import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { writtenFiles } from "./processes.ts";

function readClaudeSession(path: string): { pid?: number; sessionId?: string } {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) ?? {};
  } catch {
    return {};
  }
}

export function claudeSessionId(pid: number): string | null {
  if (pid <= 0) return null;
  const dir = join(homedir(), ".claude", "sessions");
  const own = readClaudeSession(join(dir, `${pid}.json`)).sessionId;
  if (own) return own;
  try {
    const files = readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
    return files.map((file) => readClaudeSession(join(dir, file))).find((held) => held.pid === pid && held.sessionId)?.sessionId ?? null;
  } catch {
    return null;
  }
}

const ROLLOUT = /\/rollout-[\dT-]{19}-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:_[^/]*)?\.jsonl$/;

/** Codex keeps the log of its thread open for writing, and reads those of others while it starts. Folder,
 * time and name can be those of another session. Two threads in one process prove nothing. */
export function codexThreadId(pid: number): string | null {
  if (pid <= 0) return null;
  const [thread, second] = new Set(writtenFiles(pid).flatMap((path) => ROLLOUT.exec(path)?.[1] ?? []));
  return second === undefined ? thread ?? null : null;
}
