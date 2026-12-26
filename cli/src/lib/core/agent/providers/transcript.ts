/** Byte offsets are the cursor, and both ends of a page are line boundaries: no read depends on
 * the size of the log, and pages join exactly. -> See:
 * `doc/main/cli/providers.md#chat-transcript` */

import type { FileHandle } from "node:fs/promises";
import { basename, relative } from "node:path";
import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import { readBackgroundWork, type BackgroundCount, type BackgroundWork } from "../background.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, CHUNK_BYTES, openLog, readBytes, SCAN_BYTES, scanBackward, type ChatProvider } from "./chat-log.ts";
import { NEWLINE } from "./output.ts";
import type { SessionContext, WorkingFolder } from "./session-context.ts";
import { readPlace, type SessionPlace } from "./session-place.ts";
import { resolveSubagentLog, type SubagentLog } from "./subagent-log.ts";
import { contextsOf, type LogRecord, type ReadOlder, type RecordContext } from "./transcript-context.ts";
import type { ChatContent, LineParser } from "./transcript-items.ts";

export { shownMode } from "./session-context.ts";
export type { ChatContent, ToolAction } from "./transcript-items.ts";
export { readSubagentSteps } from "./subagent-steps.ts";
export { readChatImage } from "./transcript-image.ts";
export { readChatText, type ChatTextPart } from "./transcript-record.ts";

export type ChatItem = {
  key: string;
  ts: string | null;
  leaves?: number;
  folder?: string | null;
} & (ChatContent | {
  kind: "branch";
});

export interface ChatPage {
  logId: string | null;
  items: ChatItem[];
  start: number;
  end: number;
  context: PageContext;
  subagent?: Pick<SubagentLog, "name" | "role" | "callId">;
}

export interface PageContext extends Omit<SessionContext, "cwd"> {
  process?: string;
  /** A compaction runs, or a `/compact` was just sent. */
  compacting?: boolean;
  place?: SessionPlace | null;
  background?: BackgroundCount | null;
  /** The tasks behind `background`; for Codex also refused calls. */
  running?: BackgroundWork["running"] | null;
}

export type ChatCursor = { before: number; large?: true } | { after: number };

const SPACE = 0x20;
interface ScanLimits { items: number; bytes: number }
const PAGE_TEXT = 4 * 1024 * 1024;
const FIRST_LOOK = 8;
const ONE_PAGE: ScanLimits = { items: 60, bytes: SCAN_BYTES };
/** Bounded too: what is done with a page in one go holds the event loop of the caller. */
const LARGE_PAGE: ScanLimits = { items: 1000, bytes: 64 * 1024 * 1024 };
/** More than nearly each session writes in an hour. */
const FORWARD_MAX_BYTES = 32 * 1024 * 1024;
const FORWARD_CHUNK_BYTES = 1024 * 1024;

type RecordParser = (record: Buffer, offset: number) => LogRecord[];

const recordParser = (parseLine: LineParser): RecordParser => (record, offset) =>
  record.some((byte) => byte > SPACE) ? [{ offset, ...parseLine(record.toString("utf-8")) }] : [];

interface RecordRange {
  records: LogRecord[];
  start: number;
  end: number;
  context: SessionContext;
  older?: { records: LogRecord[]; start: number };
}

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
  let pageStart: number | null = null;
  let isFirst = false;
  const { start, end } = await scanBackward(file, limit, (bytes, offset) => {
    for (const record of parse(bytes, offset)) {
      if (record.isCopied) return (isFirst = true);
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
  return { records, start: pageStart ?? (isFirst ? 0 : start), end, context, older: { records: older, start } };
}

async function readForward(file: FileHandle, after: number, size: number, parse: RecordParser, createdAt: number, wasOld: () => Promise<boolean>): Promise<RecordRange | null> {
  if (after > size || size - after > FORWARD_MAX_BYTES) return null;
  if (after > 0 && (await readBytes(file, after - 1, after))[0] !== NEWLINE) return null;

  const records: LogRecord[] = [];
  let context: SessionContext = {};
  let isOld: boolean | undefined;
  let end = after;
  let rest: Buffer = Buffer.alloc(0);
  for (let lo = after; lo < size; lo += FORWARD_CHUNK_BYTES) {
    const bytes = Buffer.concat([rest, await readBytes(file, lo, Math.min(lo + FORWARD_CHUNK_BYTES, size))]);
    let start = 0;
    for (let nl = bytes.indexOf(NEWLINE, rest.length); nl !== -1; nl = bytes.indexOf(NEWLINE, start)) {
      for (const record of parse(bytes.subarray(start, nl), end)) {
        records.push(record);
        if (record.ts !== null) isOld = Date.parse(record.ts) < createdAt;
        const { mode, ...named } = record.context;
        context = { ...context, ...named };
        if (mode !== undefined) context.mode = (isOld ??= await wasOld()) ? null : mode;
      }
      end += nl + 1 - start;
      start = nl + 1;
    }
    rest = bytes.subarray(start);
  }
  return { records: records.reverse(), start: after, end, context };
}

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

async function lastCwd(file: FileHandle, limit: number, { parseLine, cwdMark }: ChatProvider): Promise<WorkingFolder | undefined> {
  let cwd: WorkingFolder | undefined;
  await scanBackward(file, limit, (record) => {
    if (record.includes(cwdMark)) cwd = parseLine(record.toString("utf-8")).context.cwd;
    return cwd !== undefined;
  }, { oneAtLeast: false });
  return cwd;
}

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
  const isResumed = folder !== undefined && Date.parse(folder.ts) < Date.parse(session.createdAt);
  // It is only shown: no failure of it may hold back the chat.
  const work = await readBackgroundWork(session, log.id, log.size, (from) => readBytes(log.file, from, log.size)).catch(() => null);
  return {
    ...known,
    process: session.createdAt,
    compacting: session.compacting ?? session.beforeCompact !== undefined,
    place: folder ? await readPlace(isResumed ? session.sessionPath : folder.path) : null,
    background: work?.count ?? null,
    running: work?.running ?? null,
  };
}

/** An `after` that cannot be continued gives the newest page. `onLog` is awaited before the read,
 * so a watch that it sets misses nothing. `agent` is the id of a subagent, or that of the call
 * that started it: its page says nothing of the state of the session. */
export async function readChatPage(
  session: SessionState,
  cursor?: ChatCursor,
  onLog?: (path: string | null) => Promise<void>,
  agent?: string,
): Promise<Result<ChatPage>> {
  try {
    const provider = CHAT_PROVIDERS.get(session.provider);
    if (!provider) {
      throw new CliError(ErrCode.INVALID, `provider "${session.provider}" has no chat reader`);
    }
    const subagent = agent === undefined ? undefined : await resolveSubagentLog(session, agent);
    if (subagent === null) throw new CliError(ErrCode.NOT_FOUND, `no log of a subagent "${agent}" of this session`);
    const path = subagent ? subagent.path : await provider.resolveLogPath(session);
    await onLog?.(path);
    const file = await openLog(path);
    if (!path || !file) return ok({ logId: null, items: [], start: 0, end: 0, context: {} });
    try {
      const { size } = await file.stat();
      const parse = recordParser(subagent?.parseLine ?? provider.parseLine);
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
      const context = await pageContext(session, provider, { file, id: logId, size }, range, subagent || before !== null && !appended ? "older" : appended ? "appended" : "newest");
      return ok({ logId, items, start, end, context, ...(subagent && { subagent: { name: subagent.name, role: subagent.role, callId: subagent.callId } }) });
    } finally {
      await file.close();
    }
  } catch (e) {
    const isIo = Boolean((e as NodeJS.ErrnoException).syscall);
    return toErr(isIo ? new CliError(ErrCode.IO, `failed to read chat log: ${(e as Error).message}`) : e);
  }
}
