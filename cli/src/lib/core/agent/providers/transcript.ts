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
import { basename, relative } from "node:path";
import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { NEWLINE, resolveClaudeLogPath, resolveCodexLogPath } from "./output.ts";
import {
  parseClaudeLine,
  parseCodexLine,
  type ChatContent,
  type LineLink,
  type LineParser,
} from "./transcript-items.ts";

export type { ChatContent, ToolAction } from "./transcript-items.ts";

/** `key` is `<record byte offset>:<n>`, stable over all reads of one log.
 *
 *  A log can be a tree: after a rewind, or a prompt that was taken back, the next
 *  record has the `parentId` of an earlier `user` item. All from that item up to the
 *  record is a branch that was left. Pages contain it, because an older page and a
 *  poll cannot know it; the caller drops it when it has both items. */
export type ChatItem = {
  key: string;
  ts: string | null;
  parentId?: string;
  /** Where the agent worked, seen from the folder of the session: "." is that folder
   *  itself. Absent when the record does not say it. */
  folder?: string;
} & ChatContent;

export interface ChatPage {
  /** Identifies the log *file*; offsets of two different ids do not compare.
   *  Null, with no items, while the session has no log. */
  logId: string | null;
  items: ChatItem[];
  /** The byte range the page covers. `start === 0` means nothing is older. */
  start: number;
  end: number;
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
}

/** A Map keeps membership to listed ids only. `test/unit/transcript.test.ts`
 *  fails closed when a registered provider is missing here. */
const CHAT_PROVIDERS = new Map<string, ChatProvider>([
  ["claude", { resolveLogPath: resolveClaudeLogPath, parseLine: parseClaudeLine }],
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

type RecordReader = (record: Buffer, offset: number) => LineLink & { items: ChatItem[] };

function recordReader(parseLine: LineParser, sessionPath: string): RecordReader {
  return (record, offset) => {
    // A failed JSON parse per blank line would add up to seconds in a run of them.
    if (!record.some((byte) => byte > SPACE)) return { items: [] };
    const { ts, id, parentId, cwd, contents } = parseLine(record.toString("utf-8"));
    const place = { ...(parentId && { parentId }), ...(cwd && { folder: relative(sessionPath, cwd) || "." }) };
    return { id, parentId, items: contents.map((content, n) => ({ key: `${offset}:${n}`, ts, ...place, ...content })) };
  };
}

/** The page that ends at the last line boundary at or before `limit`. It does not start
 *  inside a branch that was left: what is drawn of it would go away with the next page. */
async function readBackward(file: FileHandle, limit: number, readRecord: RecordReader): Promise<PageRange> {
  const newestFirst: ChatItem[][] = [];
  let itemCount = 0;
  /** Start of the oldest record read so far; null until the first boundary. */
  let start: number | null = null;
  let end = 0;
  /** The later parts of the record whose start is not found yet. */
  let rest: Buffer[] = [];
  /** The record that the oldest one follows, until it is read. */
  let parent: string | undefined;

  const takeRecord = (offset: number, head: Buffer): void => {
    const { id, parentId, items } = readRecord(rest.length === 0 ? head : Buffer.concat([head, ...rest]), offset);
    if (id !== undefined && (parent === undefined || id === parent)) parent = parentId;
    rest = [];
    start = offset;
    itemCount += items.length;
    if (items.length > 0) newestFirst.push(items);
  };
  const page = (): PageRange => ({ items: newestFirst.reverse().flat(), start: start ?? 0, end });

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
      if (itemCount >= PAGE_ITEMS && parent === undefined) return page();
    }
    if (start !== null) {
      const head = chunk.subarray(0, recordEnd);
      if (lo === 0) takeRecord(0, head);
      else rest.unshift(head);
      // At least one record per page, or a record larger than the budget would
      // stop every page at the same offset.
      if (limit - lo >= PAGE_SCAN_BYTES && start < end) return page();
    }
    hi = lo;
  }
  return page();
}

/** Everything appended since `after`, or null when `after` is not a recent line
 *  boundary of this log. */
async function readForward(
  file: FileHandle,
  after: number,
  size: number,
  readRecord: RecordReader,
): Promise<PageRange | null> {
  if (after > size || size - after > FORWARD_MAX_BYTES) return null;
  // One byte more, to see that a line ends at `after`.
  const from = Math.max(0, after - 1);
  const bytes = await readBytes(file, from, size);
  if (after > 0 && bytes[0] !== NEWLINE) return null;

  const items: ChatItem[] = [];
  let start = after - from;
  for (let nl = bytes.indexOf(NEWLINE, start); nl !== -1; nl = bytes.indexOf(NEWLINE, start)) {
    for (const item of readRecord(bytes.subarray(start, nl), from + start).items) items.push(item);
    start = nl + 1;
  }
  return { items, start: after, end: from + start };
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
    if (!path || !file) return ok({ logId: null, items: [], start: 0, end: 0 });
    try {
      const { size } = await file.stat();
      const readRecord = recordReader(provider.parseLine, session.sessionPath);
      const appended = cursor && "after" in cursor
        ? await readForward(file, cursor.after, size, readRecord)
        : null;
      const limit = cursor && "before" in cursor ? Math.min(cursor.before, size) : size;
      const range = appended ?? await readBackward(file, limit, readRecord);
      return ok({ logId: basename(path, ".jsonl"), ...range });
    } finally {
      await file.close();
    }
  } catch (e) {
    const isIo = Boolean((e as NodeJS.ErrnoException).syscall);
    return toErr(isIo ? new CliError(ErrCode.IO, `failed to read chat log: ${(e as Error).message}`) : e);
  }
}
