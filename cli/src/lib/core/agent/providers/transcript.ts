/** The chat transcript of a live session, read in pages from its provider log.
 *
 *  Byte offsets are the cursor. A log reaches hundreds of megabytes, so a page
 *  never costs more than the bytes it covers plus one record: the tail and the
 *  older pages scan backward in chunks, a poll reads only what was appended.
 *  Both ends of a page are line boundaries, which makes pages join exactly and
 *  makes an item's `key` (its record's offset) the same in every read.
 *
 *  The session is an explicit input and failures come back as `Result`, like
 *  the other exported reads. -> See: `doc/main/cli/exports.md`,
 *  `doc/main/cli/providers.md#chat-transcript`. */

import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { NEWLINE, resolveClaudeLogPath, resolveCodexLogPath } from "./output.ts";
import { resolveClaudeContext, type SessionContext } from "./transcript-context.ts";
import {
  parseClaudeLine,
  parseCodexLine,
  type ChatContent,
  type LineParser,
} from "./transcript-items.ts";

export type { ChatContent, ToolAction } from "./transcript-items.ts";

/** `key` is `<record byte offset>:<n>`, stable over all reads of one log. */
export type ChatItem = { key: string; ts: string | null } & ChatContent;

export interface ChatPage {
  /** Identifies the log *file*; offsets of two different ids do not compare.
   *  Null, with no items, while the session has no log. */
  logId: string | null;
  items: ChatItem[];
  /** The byte range the page covers. `start === 0` means nothing is older. */
  start: number;
  end: number;
  /** What the page changes in the model and the context of the session. The newest page
   *  has all that is known, also from before its start. */
  context: SessionContext;
}

/** `before` asks for the page that ends there, `after` for what was appended
 *  since. Neither asks for the newest page. */
export type ChatCursor = { before: number } | { after: number };

const SPACE = 0x20;
const CHUNK_BYTES = 256 * 1024;
const PAGE_ITEMS = 60;
const PAGE_SCAN_BYTES = 8 * 1024 * 1024;
const FORWARD_MAX_BYTES = 4 * 1024 * 1024;

interface ChatProvider {
  resolveLogPath(session: SessionState): string | null | Promise<string | null>;
  parseLine: LineParser;
  /** Add what the log does not say. */
  resolveContext?(context: SessionContext): Promise<SessionContext>;
}

/** A Map keeps membership to listed ids only. `test/unit/transcript.test.ts`
 *  fails closed when a registered provider is missing here. */
const CHAT_PROVIDERS = new Map<string, ChatProvider>([
  ["claude", { resolveLogPath: resolveClaudeLogPath, parseLine: parseClaudeLine, resolveContext: resolveClaudeContext }],
  ["codex", { resolveLogPath: resolveCodexLogPath, parseLine: parseCodexLine }],
]);

type PageRange = Omit<ChatPage, "logId">;

/** Bytes `[from, to)`. A short read means the log shrank under us, which leaves
 *  every offset in hand meaningless. */
async function readBytes(file: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(to - from);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, from + filled);
    if (bytesRead === 0) throw new CliError(ErrCode.IO, "chat log was truncated during the read");
    filled += bytesRead;
  }
  return buffer;
}

type RecordContent = Pick<ChatPage, "items" | "context">;

/** One object for all: a log can hold millions of blank lines in a row. */
const BLANK: RecordContent = { items: [], context: {} };

function readRecord(record: Buffer, offset: number, parseLine: LineParser): RecordContent {
  // A failed JSON parse per blank line would add up to seconds in a run of them.
  if (!record.some((byte) => byte > SPACE)) return BLANK;
  const { ts, contents, context } = parseLine(record.toString("utf-8"));
  return { items: contents.map((content, n) => ({ key: `${offset}:${n}`, ts, ...content })), context };
}

/** The page that ends at the last line boundary at or before `limit`. It stops after
 *  `budget` bytes. */
async function readBackward(
  file: FileHandle,
  limit: number,
  parseLine: LineParser,
  budget = PAGE_SCAN_BYTES,
): Promise<PageRange> {
  const newestFirst: ChatItem[][] = [];
  let itemCount = 0;
  let context: SessionContext = {};
  /** Start of the oldest record read so far; null until the first boundary. */
  let start: number | null = null;
  let end = 0;
  /** The later parts of the record whose start is not found yet. */
  let rest: Buffer[] = [];

  const takeRecord = (offset: number, head: Buffer): void => {
    const read = readRecord(rest.length === 0 ? head : Buffer.concat([head, ...rest]), offset, parseLine);
    rest = [];
    start = offset;
    itemCount += read.items.length;
    if (read.items.length > 0) newestFirst.push(read.items);
    if (read !== BLANK) context = { ...read.context, ...context };
  };
  const page = (): PageRange => ({ items: newestFirst.reverse().flat(), start: start ?? 0, end, context });

  for (let hi = limit; hi > 0; ) {
    const lo = Math.max(0, hi - CHUNK_BYTES);
    const chunk = await readBytes(file, lo, hi);
    let recordEnd = chunk.length;
    for (let i = chunk.length - 1; i >= 0; i--) {
      i = chunk.lastIndexOf(NEWLINE, i);
      if (i === -1) break;
      if (start === null) start = end = lo + i + 1;
      else takeRecord(lo + i + 1, chunk.subarray(i + 1, recordEnd));
      recordEnd = i;
      if (itemCount >= PAGE_ITEMS) return page();
    }
    if (start !== null) {
      const head = chunk.subarray(0, recordEnd);
      if (lo === 0) takeRecord(0, head);
      else rest.unshift(head);
      // At least one record per page, or a record larger than the budget would
      // stop every page at the same offset.
      if (limit - lo >= budget && start < end) return page();
    }
    hi = lo;
  }
  return page();
}

/** The newest page. Its context can be older than its items: a long turn names the model
 *  only at its start. */
async function readNewest(file: FileHandle, size: number, parseLine: LineParser): Promise<PageRange> {
  const page = await readBackward(file, size, parseLine);
  let { start, context } = page;
  /** One budget for the page and what is before it. */
  let budget = PAGE_SCAN_BYTES - (size - start);
  while (start > 0 && budget > 0 && (context.model === undefined || context.tokens === undefined)) {
    const older = await readBackward(file, start, parseLine, budget);
    budget -= start - older.start;
    start = older.start;
    context = { ...older.context, ...context };
  }
  return { ...page, context };
}

/** Everything appended since `after`, or null when `after` is not a recent line
 *  boundary of this log. */
async function readForward(
  file: FileHandle,
  after: number,
  size: number,
  parseLine: LineParser,
): Promise<PageRange | null> {
  if (after > size || size - after > FORWARD_MAX_BYTES) return null;
  // One byte more, to see that a line ends at `after`.
  const from = Math.max(0, after - 1);
  const bytes = await readBytes(file, from, size);
  if (after > 0 && bytes[0] !== NEWLINE) return null;

  const items: ChatItem[] = [];
  let context: SessionContext = {};
  let start = after - from;
  for (let nl = bytes.indexOf(NEWLINE, start); nl !== -1; nl = bytes.indexOf(NEWLINE, start)) {
    const read = readRecord(bytes.subarray(start, nl), from + start, parseLine);
    for (const item of read.items) items.push(item);
    if (read !== BLANK) context = { ...context, ...read.context };
    start = nl + 1;
  }
  return { items, start: after, end: from + start, context };
}

async function openLog(path: string | null): Promise<FileHandle | null> {
  if (!path) return null;
  try {
    return await open(path, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Read one page of the session's chat.
 *
 *  An `after` that cannot be continued — past the end, more than 4 MB behind,
 *  or not a line boundary — answers with the newest page instead. The caller
 *  appends when `logId` is unchanged and `start === after`, whichever way the
 *  page was read, and replaces all it has otherwise.
 *
 *  `onLog` gets the path of the log before it is read, or null when there is none.
 *  It is awaited, so a watch that it sets misses nothing after the page.
 *
 *  Errors: `INVALID` for a provider with no chat reader, `IO` when the log
 *  cannot be read. */
export async function readChatPage(
  session: SessionState,
  cursor?: ChatCursor,
  onLog?: (path: string | null) => Promise<void>,
): Promise<Result<ChatPage>> {
  try {
    const provider = CHAT_PROVIDERS.get(session.provider);
    if (!provider) {
      throw new CliError(ErrCode.INVALID, `provider "${session.provider}" has no chat reader`);
    }
    const path = await provider.resolveLogPath(session);
    await onLog?.(path);
    const file = await openLog(path);
    if (!path || !file) return ok({ logId: null, items: [], start: 0, end: 0, context: {} });
    try {
      const { size } = await file.stat();
      const { parseLine } = provider;
      const appended = cursor && "after" in cursor
        ? await readForward(file, cursor.after, size, parseLine)
        : null;
      const range = appended ?? (cursor && "before" in cursor
        ? await readBackward(file, Math.min(cursor.before, size), parseLine)
        : await readNewest(file, size, parseLine));
      const context = await provider.resolveContext?.(range.context) ?? range.context;
      return ok({ logId: basename(path, ".jsonl"), ...range, context });
    } finally {
      await file.close();
    }
  } catch (e) {
    const isIo = Boolean((e as NodeJS.ErrnoException).syscall);
    return toErr(isIo ? new CliError(ErrCode.IO, `failed to read chat log: ${(e as Error).message}`) : e);
  }
}
