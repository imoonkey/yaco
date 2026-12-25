/** One record of the log of a session, by the key of an item. -> See:
 * `doc/main/cli/providers.md#one-record` */

import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, CHUNK_BYTES, openLog, readBytes, type ChatProvider } from "./chat-log.ts";
import { NEWLINE } from "./output.ts";
import { resolveSubagentLog } from "./subagent-log.ts";
import { whole } from "./transcript-diff.ts";
import type { LineParser } from "./transcript-items.ts";

export interface ChatRecordRef {
  logId: string;
  /** The offset in the key of the item. */
  offset: number;
  /** The id of the subagent whose log it is. */
  agent?: string;
}

export interface ChatRecord {
  provider: ChatProvider;
  parseLine: LineParser;
  file: FileHandle;
  size: number;
  text: string;
}

/** To parse a record holds the event loop of the caller. */
export const MAX_RECORD_BYTES = 32 * 1024 * 1024;

/** Null when no record starts at `offset`. */
export async function readRecord(file: FileHandle, offset: number, size: number): Promise<Buffer | null> {
  if (offset >= size || (offset > 0 && (await readBytes(file, offset - 1, offset))[0] !== NEWLINE)) return null;
  const chunks: Buffer[] = [];
  for (let from = offset; from < size; from += CHUNK_BYTES) {
    if (from - offset >= MAX_RECORD_BYTES) throw new CliError(ErrCode.INVALID, "the record is too large");
    const chunk = await readBytes(file, from, Math.min(size, from + CHUNK_BYTES));
    const end = chunk.indexOf(NEWLINE);
    chunks.push(end === -1 ? chunk : chunk.subarray(0, end));
    if (end !== -1) break;
  }
  return Buffer.concat(chunks);
}

/** The complete records from `start` on, where one begins. */
export async function* readRecords(file: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
  let rest: Buffer[] = [];
  for (let from = start; from < end; from += CHUNK_BYTES) {
    const chunk = await readBytes(file, from, Math.min(end, from + CHUNK_BYTES));
    let at = 0;
    for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, at)) {
      yield Buffer.concat([...rest, chunk.subarray(at, nl)]);
      rest = [];
      at = nl + 1;
    }
    rest.push(chunk.subarray(at));
  }
}

/** Null when the log of the session, or of its subagent, has no such record. */
export async function withRecord<T>(
  session: SessionState,
  { logId, offset, agent }: ChatRecordRef,
  read: (record: ChatRecord) => T | null | Promise<T | null>,
): Promise<Result<T | null>> {
  try {
    const provider = CHAT_PROVIDERS.get(session.provider);
    if (!provider) return ok(null);
    const subagent = agent === undefined ? null : await resolveSubagentLog(session, agent);
    const path = agent === undefined ? await provider.resolveLogPath(session) : subagent?.path ?? null;
    if (!path || basename(path, ".jsonl") !== logId) return ok(null);
    const file = await openLog(path);
    if (!file) return ok(null);
    try {
      const { size } = await file.stat();
      const text = (await readRecord(file, offset, size))?.toString("utf-8");
      return ok(text === undefined ? null : await read({ provider, parseLine: subagent?.parseLine ?? provider.parseLine, file, size, text }));
    } finally {
      await file.close();
    }
  } catch (e) {
    return toErr(e);
  }
}

export type ChatTextPart = "input" | "text" | "diff";

/** All of a text that the page has cut. `index` is the number after the offset in the key. */
export function readChatText(session: SessionState, { index, part, ...ref }: ChatRecordRef & { index: number; part: ChatTextPart }): Promise<Result<string | null>> {
  return withRecord(session, ref, ({ parseLine, text }) => {
    const item = whole(() => parseLine(text)).contents[index];
    if (item?.kind === "tool") return part === "input" ? item.input : null;
    if (item?.kind !== "tool_result") return null;
    return part === "text" ? item.text : part === "diff" ? item.diff?.text ?? null : null;
  });
}
