import { existsSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { CliError, ErrCode } from "../../errors.ts";
import { claudeJobOf, isMovedConversation } from "../claude-job.ts";
import type { SessionState } from "../model.ts";
import { NEWLINE, resolveClaudeLogPath, resolveCodexLogPath } from "./output.ts";
import { resolveClaudeContext, type SessionContext } from "./session-context.ts";
import { parseClaudeLine, parseCodexLine, type LineParser } from "./transcript-items.ts";

export const CHUNK_BYTES = 256 * 1024;
export const SCAN_BYTES = 8 * 1024 * 1024;

export interface ChatProvider {
  resolveLogPath(session: SessionState): string | null | Promise<string | null>;
  parseLine: LineParser;
  cwdMark: string;
  resolveContext?(context: SessionContext): Promise<SessionContext>;
}

/** Claude makes the log of a conversation that it moved to its daemon with the first prompt
 *  there. Until then the one before the move shows the same conversation. */
function claudeChatLog(session: SessionState): string | null {
  const path = resolveClaudeLogPath(session);
  if (!path || existsSync(path)) return path;
  const job = claudeJobOf(session);
  if (!job?.movedFrom || job.sessionId !== session.sessionId || !isMovedConversation(job)) return path;
  return resolveClaudeLogPath({ ...session, sessionId: job.movedFrom });
}

/** A Map, because an object also has the keys `toString` and `constructor`. */
export const CHAT_PROVIDERS = new Map<string, ChatProvider>([
  ["claude", { resolveLogPath: claudeChatLog, parseLine: parseClaudeLine, cwdMark: '"cwd":', resolveContext: resolveClaudeContext }],
  ["codex", { resolveLogPath: resolveCodexLogPath, parseLine: parseCodexLine, cwdMark: '"turn_context"' }],
]);

export async function openLog(path: string | null): Promise<FileHandle | null> {
  if (!path) return null;
  try {
    return await open(path, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** A short read means that the log got shorter: then no offset is right any more. */
export async function readBytes(file: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(to - from);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, from + filled);
    if (bytesRead === 0) throw new CliError(ErrCode.IO, "chat log was truncated during the read");
    filled += bytesRead;
  }
  return buffer;
}

export async function scanBackward(
  file: FileHandle,
  limit: number,
  take: (record: Buffer, offset: number) => boolean,
  { oneAtLeast = true, budget = SCAN_BYTES } = {},
): Promise<{ start: number; end: number }> {
  let start: number | null = null;
  let end = 0;
  let rest: Buffer[] = [];

  const takeRecord = (offset: number, head: Buffer): boolean => {
    const record = rest.length === 0 ? head : Buffer.concat([head, ...rest]);
    rest = [];
    start = offset;
    return take(record, offset);
  };

  for (let hi = limit; hi > 0; ) {
    const lo = Math.max(0, hi - CHUNK_BYTES);
    const chunk = await readBytes(file, lo, hi);
    let recordEnd = chunk.length;
    for (let i = chunk.length - 1; i >= 0; i--) {
      i = chunk.lastIndexOf(NEWLINE, i);
      if (i === -1) break;
      if (start === null) start = end = lo + i + 1;
      else if (takeRecord(lo + i + 1, chunk.subarray(i + 1, recordEnd))) return { start, end };
      recordEnd = i;
    }
    if (start !== null) {
      const head = chunk.subarray(0, recordEnd);
      if (lo === 0) takeRecord(0, head);
      else rest.unshift(head);
      // One record at least, or one that is larger than the budget would stop every page at the
      // same offset.
      if (limit - lo >= budget && (start < end || !oneAtLeast)) break;
    }
    hi = lo;
  }
  return { start: start ?? 0, end };
}
