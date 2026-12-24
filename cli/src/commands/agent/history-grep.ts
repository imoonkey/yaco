/** `yaco agent history --grep <text>`: the sessions that have a text in a message.
 *
 *  A log can hold the text outside of a message, so the scan of its bytes only selects
 *  the logs, and the messages decide. */

import { closeSync, openSync, readSync } from "node:fs";
import { callingAgent } from "../../lib/core/agent/whoami.ts";
import { messagesForProvider } from "../../lib/core/agent/providers/message-read.ts";
import { readLines } from "../../lib/core/agent/providers/output.ts";
import { sessionLogs, type SessionLogs } from "../../lib/core/agent/providers/session-logs.ts";
import type { HistorySession, MessageFull } from "../../lib/core/agent/providers/types.ts";

export interface GrepMatch extends Pick<MessageFull, "index" | "role" | "types"> {
  /** How many messages of the log have the text; the rest is about one of them. */
  messages: number;
  /** The words around it, on one line. */
  text: string;
  /** The log that `index` is of, when it is an earlier one of the session, which
   *  `agent messages` does not read. */
  log?: string;
}

export interface GrepResult<T> {
  found: (T & { match: GrepMatch })[];
  /** Sessions with a log that could not be read. */
  unread: number;
}

const BEFORE = 80;
const AFTER = 160;

/** White space as it was said or as JSON writes it. */
const SPACE = "(?:\\s|\\\\+[nrtf])+";

/** `text` in any case, as it was said and as JSON writes it, also JSON in JSON: a message
 *  shows the input of a tool that way. Each white space fits any other. */
function patternSource(text: string): string {
  return text.trim().replace(/\s+|\\+|"|[$.*+?()[\]{}|^/]/g, (part) => {
    if (part.startsWith("\\")) return "\\\\+";
    if (part === '"') return '\\\\*"';
    return part.trim() === "" ? SPACE : `\\${part}`;
  });
}

/** The first `limit` of `rows` that have `text` in a message, in their order. The session
 *  that asks is left out: its own command has the text. */
export async function grepSessions<T extends HistorySession>(rows: readonly T[], text: string, limit: number): Promise<GrepResult<T>> {
  const caller = callingAgent();
  const self = caller && caller !== "unknown" ? caller.handle : undefined;
  const logs = sessionLogs();
  const source = patternSource(text);
  const isCandidate = byteScan(source);
  const pattern = new RegExp(source, "i");
  const found: GrepResult<T>["found"] = [];
  let unread = 0;
  for (const row of rows) {
    if (found.length === limit) break;
    const own = logs.get(row.sessionId);
    if (!own || (self && row.liveSessionName === self)) continue;
    const { match, isUnread } = await grepLogs(own, isCandidate, pattern);
    if (match) found.push({ ...row, match });
    if (isUnread) unread++;
  }
  return { found, unread };
}

/** The match in the newest log of the session that has one. */
async function grepLogs({ provider, paths }: SessionLogs, isCandidate: (path: string) => boolean, pattern: RegExp) {
  let isUnread = false;
  for (const path of paths.toReversed()) {
    try {
      const match = isCandidate(path) ? await grepMessages(provider, path, pattern) : null;
      if (match) return { match: path === paths.at(-1) ? match : { ...match, log: path }, isUnread };
    } catch (e) {
      if (!(e as NodeJS.ErrnoException).code) throw e;
      isUnread = true;
    }
  }
  return { match: null, isUnread };
}

async function grepMessages(provider: string, path: string, pattern: RegExp): Promise<GrepMatch | null> {
  const { parseLine } = messagesForProvider(provider)!;
  let index = -1;
  let messages = 0;
  // What was said tells more than the output of a tool, and the last word more than the first.
  let best: Omit<GrepMatch, "messages"> | null = null;
  for await (const line of readLines(path)) {
    const message = parseLine(line);
    if (!message) continue;
    index++;
    const hit = pattern.exec(message.text);
    if (!hit) continue;
    messages++;
    if (best?.types.includes("text") && !message.types.includes("text")) continue;
    best = { index, role: message.role, types: message.types, text: around(message.text, hit) };
  }
  return best && { messages, ...best };
}

function around(text: string, hit: RegExpExecArray): string {
  const from = Math.max(0, hit.index - BEFORE);
  const to = hit.index + hit[0].length + AFTER;
  return `${from > 0 ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ").trim()}${to < text.length ? "…" : ""}`;
}

const CHUNK = 1 << 20;
/** The most that white space and escapes add to the text. */
const SLACK = 4096;

/** The same in UTF-8 bytes. It must fit no other byte: a wider one makes the search of
 *  words with spaces between them polynomial. */
const SPACE_BYTES = String.raw`(?:[\t-\r ]|\xc2\xa0|\xe1\x9a\x80|\xe2\x80[\x80-\x8a\xa8\xa9\xaf]|\xe2\x81\x9f|\xe3\x80\x80|\xef\xbb\xbf|\\+[nrtf])+`;

const bytesOf = (text: string): string => Buffer.from(text).toString("latin1");

/** The source for bytes read as Latin-1, which are three times faster to search than decoded
 *  text. Outside of ASCII, a letter is the bytes of either case. */
function byteSource(source: string): string {
  return source.replaceAll(SPACE, SPACE_BYTES).replace(/[^\x00-\x7f]/gu, (char) => {
    const forms = new Set([char, char.toLowerCase(), char.toUpperCase()].map(bytesOf));
    return `(?:${[...forms].join("|")})`;
  });
}

/** Tells whether a log can hold the pattern. */
function byteScan(source: string): (path: string) => boolean {
  const pattern = new RegExp(byteSource(source), "i");
  const overlap = Buffer.byteLength(source) + SLACK;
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
