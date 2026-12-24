/** `yaco agent history --grep <text>`: the sessions that have a text in a message.
 *
 *  A log can hold the text outside of a message, so the scan of its bytes only selects
 *  the logs, and the messages decide. */

import { closeSync, openSync, readSync } from "node:fs";
import { callingAgent } from "../../lib/core/agent/whoami.ts";
import { readMessageRows } from "../../lib/core/agent/providers/message-read.ts";
import { sessionLogs, sourceOf, type SessionLog } from "../../lib/core/agent/providers/session-logs.ts";
import type { HistorySession, MessageFull } from "../../lib/core/agent/providers/types.ts";
import { CliError, type ErrCode } from "../../lib/core/errors.ts";
import { isErr } from "../../lib/core/result.ts";

export interface GrepMatch extends Pick<MessageFull, "index" | "role" | "types"> {
  /** How many messages have the text; the rest is about one of them. */
  messages: number;
  /** The words around it, on one line. */
  text: string;
}

const BEFORE = 80;
const AFTER = 160;

const literal = (text: string): RegExp => new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "i");

/** The first `limit` of `rows` that have `text` in a message, in their order. The session
 *  that asks is left out: its own command has the text. */
export async function grepSessions<T extends HistorySession>(rows: readonly T[], text: string, limit: number): Promise<(T & { match: GrepMatch })[]> {
  const caller = callingAgent();
  const self = caller && caller !== "unknown" ? caller.handle : undefined;
  const logs = sessionLogs();
  const isCandidate = byteScan(text);
  const found: (T & { match: GrepMatch })[] = [];
  for (const row of rows) {
    if (found.length === limit) break;
    const log = logs.get(row.sessionId);
    if (!log || (self && row.liveSessionName === self)) continue;
    const match = isCandidate(log.path) ? await grepLog(log, text) : null;
    if (match) found.push({ ...row, match });
  }
  return found;
}

async function grepLog(log: SessionLog, text: string): Promise<GrepMatch | null> {
  const read = await readMessageRows(sourceOf(log));
  if (isErr(read)) throw new CliError(read.code as ErrCode, read.message, read.details);
  const pattern = literal(text);
  const hits = read.value.filter((row) => pattern.test(row.text));
  // What was said tells more than the output of a tool, and the last word more than the first.
  const best = hits.findLast((row) => row.types.includes("text")) ?? hits.at(-1);
  if (!best) return null;
  const at = best.text.search(pattern);
  const [from, to] = [Math.max(0, at - BEFORE), at + text.length + AFTER];
  const words = best.text.slice(from, to).replace(/\s+/g, " ").trim();
  return {
    messages: hits.length, index: best.index, role: best.role, types: best.types,
    text: `${from > 0 ? "…" : ""}${words}${to < best.text.length ? "…" : ""}`,
  };
}

const CHUNK = 1 << 20;

/** Tells whether a log can hold `text`, as JSON writes it. Bytes read as Latin-1 are three
 *  times faster to search than decoded text; one character outside of ASCII, which has
 *  another case in other bytes, matches any other one. */
function byteScan(text: string): (path: string) => boolean {
  const written = JSON.stringify(text).slice(1, -1);
  const pattern = new RegExp(literal(written).source.replace(/[^\x00-\x7f]/gu, "[\\x80-\\xff]{1,4}"), "i");
  const overlap = Buffer.byteLength(written) * 4;
  const buffer = Buffer.allocUnsafe(overlap + CHUNK);
  return (path) => {
    const file = openSync(path, "r");
    try {
      let kept = 0;
      for (;;) {
        const read = readSync(file, buffer, kept, CHUNK, null);
        if (read === 0) return false;
        const end = kept + read;
        if (pattern.test(buffer.toString("latin1", 0, end))) return true;
        kept = Math.min(overlap, end);
        buffer.copyWithin(0, end - kept, end);
      }
    } finally {
      closeSync(file);
    }
  };
}
