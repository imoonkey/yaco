/** The chat transcript of a live session, read in pages from its provider log.
 *
 *  Byte offsets are the cursor. A log reaches hundreds of megabytes, so a page
 *  never costs more than the bytes it covers plus one record: the tail and the
 *  older pages scan backward in chunks, a poll reads what was appended. Both also
 *  read the few records before the page that its items depend on, about 8 MB at most
 *  (`transcript-context.ts`). The newest page looks behind its items for the model and the
 *  tokens too, in the same scan and its budget (`session-context.ts`).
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
import { resolveClaudeContext, type SessionContext } from "./session-context.ts";
import { contextsOf, type LogRecord, type ReadOlder, type RecordContext } from "./transcript-context.ts";
import {
  parseClaudeLine,
  parseCodexLine,
  type ChatContent,
  type LineParser,
} from "./transcript-items.ts";

export type { ChatContent, ToolAction } from "./transcript-items.ts";

/** `key` is `<record byte offset>:<n>`, stable over all reads of one log. */
export type ChatItem = {
  key: string;
  ts: string | null;
  /** All from this offset up to the item is a branch of the conversation that was left:
   *  a prompt that was taken back or rewound, and what came of it. Pages contain it, so
   *  that they join; the caller does not show it. */
  leaves?: number;
  /** Where the agent worked, seen from the folder of the session. Absent for that one,
   *  null when it is too far back in the log to know. */
  folder?: string | null;
} & (ChatContent | {
  /** Draws nothing: a record without content that `leaves` a branch. */
  kind: "branch";
});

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
/** Records read at first to find what a page depends on. */
const FIRST_LOOK = 8;
const SCAN_BYTES = 8 * 1024 * 1024;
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

/** The records that end at the last line boundary at or before `limit`, the newest
 *  first, until `take` returns true, byte 0, or the scan budget. */
async function scanBackward(
  file: FileHandle,
  limit: number,
  take: (record: Buffer, offset: number) => boolean,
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
      if (limit - lo >= SCAN_BYTES && start < end) break;
    }
    hi = lo;
  }
  return { start: start ?? 0, end };
}

type RecordParser = (record: Buffer, offset: number) => LogRecord[];

/** No record for a blank line: a failed JSON parse for each would add up to seconds in a
 *  run of them. */
const recordParser = (parseLine: LineParser): RecordParser => (record, offset) =>
  record.some((byte) => byte > SPACE) ? [{ offset, ...parseLine(record.toString("utf-8")) }] : [];

/** A byte range, and its records, the newest first. */
interface RecordRange {
  records: LogRecord[];
  start: number;
  end: number;
  /** What the records change. */
  context: SessionContext;
  /** Records before `start` that the scan read too, and where they start. */
  older?: { records: LogRecord[]; start: number };
}

/** With `findContext` the scan goes on behind the full page until the model and the tokens
 *  are known: a long turn names the model only at its start. Both have one budget. */
async function readBackward(file: FileHandle, limit: number, parse: RecordParser, findContext: boolean): Promise<RecordRange> {
  const records: LogRecord[] = [];
  const older: LogRecord[] = [];
  let itemCount = 0;
  let context: SessionContext = {};
  /** Where the page starts, once it is full. */
  let pageStart: number | null = null;
  const { start, end } = await scanBackward(file, limit, (bytes, offset) => {
    for (const record of parse(bytes, offset)) {
      (pageStart === null ? records : older).push(record);
      itemCount += record.contents.length;
      context = { ...record.context, ...context };
    }
    if (itemCount >= PAGE_ITEMS) pageStart ??= offset;
    return pageStart !== null && (!findContext || (context.model !== undefined && context.tokens !== undefined));
  });
  return { records, start: pageStart ?? start, end, context, older: { records: older, start } };
}

/** Everything appended since `after`, or null when `after` is not a recent line
 *  boundary of this log. */
async function readForward(file: FileHandle, after: number, size: number, parse: RecordParser): Promise<RecordRange | null> {
  if (after > size || size - after > FORWARD_MAX_BYTES) return null;
  // One byte more, to see that a line ends at `after`.
  const from = Math.max(0, after - 1);
  const bytes = await readBytes(file, from, size);
  if (after > 0 && bytes[0] !== NEWLINE) return null;

  const records: LogRecord[] = [];
  let context: SessionContext = {};
  let start = after - from;
  for (let nl = bytes.indexOf(NEWLINE, start); nl !== -1; nl = bytes.indexOf(NEWLINE, start)) {
    for (const record of parse(bytes.subarray(start, nl), from + start)) {
      records.push(record);
      context = { ...context, ...record.context };
    }
    start = nl + 1;
  }
  return { records: records.reverse(), start: after, end: from + start, context };
}

/** Reads on from the start of the page toward byte 0: first what the scan of the page has
 *  read already, or a few records, because the answer is most often there, then a chunk
 *  each time. */
function olderReader(file: FileHandle, { older, start: pageStart }: RecordRange, parse: RecordParser): ReadOlder {
  const start = older?.start ?? pageStart;
  let known = older?.records ?? [];
  let limit = start;
  return async () => {
    if (known.length > 0) {
      const records = known;
      known = [];
      return records;
    }
    const records: LogRecord[] = [];
    while (records.length === 0 && limit > 0) {
      const from = limit;
      const range = await scanBackward(file, limit, (bytes, offset) => {
        records.push(...parse(bytes, offset));
        return from === start ? records.length >= FIRST_LOOK : from - offset >= CHUNK_BYTES;
      });
      limit = range.start;
    }
    return records;
  };
}

function itemsOf({ offset, ts, contents }: LogRecord, { leaves, cwd }: RecordContext, sessionPath: string): ChatItem[] {
  const folder = cwd && relative(sessionPath, cwd);
  const drawn = contents.length === 0 && leaves !== undefined ? [{ kind: "branch" as const }] : contents;
  return drawn.map((content, n) => ({
    key: `${offset}:${n}`, ts, ...(leaves !== undefined && { leaves }), ...((folder || folder === null) && { folder }), ...content,
  }));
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
      const parse = recordParser(provider.parseLine);
      const appended = cursor && "after" in cursor
        ? await readForward(file, cursor.after, size, parse)
        : null;
      const before = cursor && "before" in cursor ? cursor.before : null;
      const range = appended ?? await readBackward(file, Math.min(before ?? size, size), parse, before === null);
      const { records, start, end } = range;
      const contexts = await contextsOf(records, olderReader(file, range, parse));
      const items = records.map((record, i) => itemsOf(record, contexts[i]!, session.sessionPath)).reverse().flat();
      return ok({ logId: basename(path, ".jsonl"), items, start, end, context: await provider.resolveContext?.(range.context) ?? range.context });
    } finally {
      await file.close();
    }
  } catch (e) {
    const isIo = Boolean((e as NodeJS.ErrnoException).syscall);
    return toErr(isIo ? new CliError(ErrCode.IO, `failed to read chat log: ${(e as Error).message}`) : e);
  }
}
