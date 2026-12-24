/** The chat transcript of a live session, read in pages from its provider log.
 *
 *  Byte offsets are the cursor. A log reaches hundreds of megabytes, so no read depends
 *  on its size. The newest and the older pages scan backward in chunks, 8 MB at most or
 *  one larger record; the newest one looks in that scan for the state of the session too
 *  (`session-context.ts`). A poll reads what was appended, and further back to the folder
 *  of the agent, 8 MB at most, because its branch changes without a record. All also read the records
 *  before the page that its items depend on, up to 8 MB before the item
 *  (`transcript-context.ts`).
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
import { readBackground, type BackgroundCount } from "../background.ts";
import type { SessionState } from "../model.ts";
import { NEWLINE, resolveClaudeLogPath, resolveCodexLogPath } from "./output.ts";
import { resolveClaudeContext, type SessionContext, type WorkingFolder } from "./session-context.ts";
import { readPlace, type SessionPlace } from "./session-place.ts";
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
  /** What the page changes in the state of the session. The newest page has all that is
   *  known, also from before its start. */
  context: PageContext;
}

export interface PageContext extends Omit<SessionContext, "cwd"> {
  /** Names the process of the agent: another one has a mode of its own. Absent as `place`. */
  process?: string;
  /** Where the agent works, as it is at the read. Null when the log does not say it near its
   *  end; absent on an older page. */
  place?: SessionPlace | null;
  /** What runs in the background at the read. Null when it is not known; absent as `place`. */
  background?: BackgroundCount | null;
}

/** `before` asks for the page that ends there, a `large` one for a caller that
 *  wants much of the log; `after` for what was appended since. Neither asks for the newest page. */
export type ChatCursor = { before: number; large?: true } | { after: number };

const SPACE = 0x20;
const CHUNK_BYTES = 256 * 1024;
/** Where a backward scan stops. */
interface ScanLimits { items: number; bytes: number }
/** A page ends with the record that brings its items to this many characters of JSON: the
 *  caller writes them in one go. */
const PAGE_TEXT = 4 * 1024 * 1024;
/** Records read at first to find what a page depends on. */
const FIRST_LOOK = 8;
const SCAN_BYTES = 8 * 1024 * 1024;
const ONE_PAGE: ScanLimits = { items: 60, bytes: SCAN_BYTES };
/** Bounded too: what is done with a page in one go holds the event loop of the caller. */
const LARGE_PAGE: ScanLimits = { items: 1000, bytes: 64 * 1024 * 1024 };
const FORWARD_MAX_BYTES = 4 * 1024 * 1024;

interface ChatProvider {
  resolveLogPath(session: SessionState): string | null | Promise<string | null>;
  parseLine: LineParser;
  /** In each record that says where the agent works. */
  cwdMark: string;
  /** Add what the log does not say. */
  resolveContext?(context: SessionContext): Promise<SessionContext>;
}

/** A Map keeps membership to listed ids only. `test/unit/transcript.test.ts`
 *  fails closed when a registered provider is missing here. */
const CHAT_PROVIDERS = new Map<string, ChatProvider>([
  ["claude", { resolveLogPath: resolveClaudeLogPath, parseLine: parseClaudeLine, cwdMark: '"cwd":', resolveContext: resolveClaudeContext }],
  ["codex", { resolveLogPath: resolveCodexLogPath, parseLine: parseCodexLine, cwdMark: '"turn_context"' }],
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
 *  first, until `take` returns true, byte 0, or the scan budget. With `oneAtLeast` a record
 *  that is larger than the budget is read too. */
async function scanBackward(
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

/** A record that names the model or the mode names the folder too. */
const isComplete = ({ model, tokens, mode }: SessionContext): boolean =>
  model !== undefined && tokens !== undefined && mode !== undefined;

/** With `findContext` the scan goes on behind the full page until the context is complete:
 *  a long turn names the model only at its start. Both have one budget. */
async function readBackward(file: FileHandle, limit: number, parse: RecordParser, findContext: boolean, createdAt: number, limits: ScanLimits): Promise<RecordRange> {
  const records: LogRecord[] = [];
  const older: LogRecord[] = [];
  let itemCount = 0;
  let textSize = 0;
  let context: SessionContext = {};
  /** A mode whose record has no time: it came after the next older record that has one. */
  let mode: SessionContext["mode"];
  /** Where the page starts, once it is full. */
  let pageStart: number | null = null;
  const { start, end } = await scanBackward(file, limit, (bytes, offset) => {
    for (const record of parse(bytes, offset)) {
      (pageStart === null ? records : older).push(record);
      itemCount += record.contents.length;
      if (pageStart === null && record.contents.length > 0) textSize += JSON.stringify(record.contents).length;
      const { mode: named, ...rest } = record.context;
      context = { ...rest, ...context };
      if (mode === undefined) mode = named; // Null is a mode too.
      if (record.ts !== null && context.mode === undefined) {
        // A process that was resumed has a mode of its own, and its first prompt tells it.
        if (Date.parse(record.ts) < createdAt) context.mode = null;
        else if (mode !== undefined) context.mode = mode;
      }
    }
    if (itemCount >= limits.items || textSize >= PAGE_TEXT) pageStart ??= offset;
    return pageStart !== null && (!findContext || isComplete(context));
  }, { budget: limits.bytes });
  return { records, start: pageStart ?? start, end, context, older: { records: older, start } };
}

/** Everything appended since `after`, or null when `after` is not a recent line
 *  boundary of this log. `wasOld` tells whether the log before `after` is from before this
 *  process, which has a mode of its own, or of a time that is not known. */
async function readForward(file: FileHandle, after: number, size: number, parse: RecordParser, createdAt: number, wasOld: () => Promise<boolean>): Promise<RecordRange | null> {
  if (after > size || size - after > FORWARD_MAX_BYTES) return null;
  // One byte more, to see that a line ends at `after`.
  const from = Math.max(0, after - 1);
  const bytes = await readBytes(file, from, size);
  if (after > 0 && bytes[0] !== NEWLINE) return null;

  const records: LogRecord[] = [];
  let context: SessionContext = {};
  /** The last time in the log is from before this process. */
  let isOld: boolean | undefined;
  let start = after - from;
  for (let nl = bytes.indexOf(NEWLINE, start); nl !== -1; nl = bytes.indexOf(NEWLINE, start)) {
    for (const record of parse(bytes.subarray(start, nl), from + start)) {
      records.push(record);
      if (record.ts !== null) isOld = Date.parse(record.ts) < createdAt;
      const { mode, ...rest } = record.context;
      context = { ...context, ...rest };
      if (mode !== undefined) context.mode = (isOld ??= await wasOld()) ? null : mode;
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

/** The folder that the last record before `limit` with one names. */
async function lastCwd(file: FileHandle, limit: number, { parseLine, cwdMark }: ChatProvider): Promise<WorkingFolder | undefined> {
  let cwd: WorkingFolder | undefined;
  await scanBackward(file, limit, (record) => {
    if (record.includes(cwdMark)) cwd = parseLine(record.toString("utf-8")).context.cwd;
    return cwd !== undefined;
  }, { oneAtLeast: false });
  return cwd;
}

/** `log.size` is the end of the log. The scan of a newest page has looked for the folder
 *  already; a page of what was appended says it only when it changed. */
async function pageContext(
  session: SessionState,
  provider: ChatProvider,
  log: { file: FileHandle; id: string; size: number },
  { context, start }: RecordRange,
  kind: "newest" | "appended" | "older",
): Promise<PageContext> {
  const { cwd, ...known } = await provider.resolveContext?.(context) ?? context;
  if (kind === "older") return known;
  const folder = cwd ?? (kind === "appended" ? await lastCwd(log.file, start, provider) : undefined);
  // The log goes on after a resume, but that process began in the folder of the session.
  const isResumed = folder !== undefined && Date.parse(folder.ts) < Date.parse(session.createdAt);
  return {
    ...known,
    process: session.createdAt,
    place: folder ? await readPlace(isResumed ? session.sessionPath : folder.path) : null,
    // It is only shown: no failure of it may hold back the chat.
    background: await readBackground(session, log.id, log.size, (from) => readBytes(log.file, from, log.size)).catch(() => null),
  };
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
      const createdAt = Date.parse(session.createdAt);
      const appended = cursor && "after" in cursor
        ? await readForward(file, cursor.after, size, parse, createdAt, async () => {
          const last = await lastCwd(file, cursor.after, provider);
          return last === undefined || Date.parse(last.ts) < createdAt;
        })
        : null;
      const before = cursor && "before" in cursor ? cursor.before : null;
      const limits = cursor && "before" in cursor && cursor.large ? LARGE_PAGE : ONE_PAGE;
      const range = appended ?? await readBackward(file, Math.min(before ?? size, size), parse, before === null, createdAt, limits);
      const { records, start, end } = range;
      const contexts = await contextsOf(records, olderReader(file, range, parse));
      const items = records.map((record, i) => itemsOf(record, contexts[i]!, session.sessionPath)).reverse().flat();
      const logId = basename(path, ".jsonl");
      const context = await pageContext(session, provider, { file, id: logId, size }, range, appended ? "appended" : before === null ? "newest" : "older");
      return ok({ logId, items, start, end, context });
    } finally {
      await file.close();
    }
  } catch (e) {
    const isIo = Boolean((e as NodeJS.ErrnoException).syscall);
    return toErr(isIo ? new CliError(ErrCode.IO, `failed to read chat log: ${(e as Error).message}`) : e);
  }
}
