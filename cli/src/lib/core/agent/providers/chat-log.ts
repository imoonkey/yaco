/** The provider log that the chat, the context and the last answer are read from: where it
 *  is, how a line of it reads, and a scan from its end that does not depend on its size. */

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
  /** In each record that says where the agent works. */
  cwdMark: string;
  /** Add what the log does not say. */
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

/** A Map keeps membership to listed ids only. `test/unit/transcript.test.ts`
 *  fails closed when a registered provider is missing here. */
export const CHAT_PROVIDERS = new Map<string, ChatProvider>([
  ["claude", { resolveLogPath: claudeChatLog, parseLine: parseClaudeLine, cwdMark: '"cwd":', resolveContext: resolveClaudeContext }],
  ["codex", { resolveLogPath: resolveCodexLogPath, parseLine: parseCodexLine, cwdMark: '"turn_context"' }],
]);

/** Null while there is no log. */
export async function openLog(path: string | null): Promise<FileHandle | null> {
  if (!path) return null;
  try {
    return await open(path, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Bytes `[from, to)`. A short read means the log shrank under us, which leaves
 *  every offset in hand meaningless. */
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

/** The records that end at the last line boundary at or before `limit`, the newest
 *  first, until `take` returns true, byte 0, or the scan budget. With `oneAtLeast` a record
 *  that is larger than the budget is read too. */
export async function scanBackward(
  file: FileHandle,
  limit: number,
  take: (record: Buffer, offset: number) => boolean,
  { oneAtLeast = true, budget = SCAN_BYTES } = {},
): Promise<{ start: number; end: number }> {
  /** Start of the oldest record read so far; null until the first boundary. */
  let start: number | null = null;
  let end = 0;
  /** The later parts of the record whose start is not found yet. */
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
      // At least one record per page, or a record larger than the budget would
      // stop every page at the same offset.
      if (limit - lo >= budget && (start < end || !oneAtLeast)) break;
    }
    hi = lo;
  }
  return { start: start ?? 0, end };
}
