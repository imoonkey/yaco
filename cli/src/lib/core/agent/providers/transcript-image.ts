/** A picture that the user sent, out of the log of its session. -> See:
 * `doc/main/cli/providers.md#pictures-of-a-prompt` */

import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, CHUNK_BYTES, openLog, readBytes, scanBackward } from "./chat-log.ts";
import { NEWLINE } from "./output.ts";

export interface ChatImageRef {
  logId: string;
  /** The offset in the key of the item. */
  offset: number;
  index: number;
}

/** To parse a record holds the event loop of the caller. */
const MAX_RECORD_BYTES = 32 * 1024 * 1024;

const tooLarge = () => new CliError(ErrCode.INVALID, "the record of the image is too large");

async function readRecord(file: FileHandle, offset: number, size: number): Promise<Buffer | null> {
  if (offset >= size || (offset > 0 && (await readBytes(file, offset - 1, offset))[0] !== NEWLINE)) return null;
  const chunks: Buffer[] = [];
  for (let from = offset; from < size; from += CHUNK_BYTES) {
    if (from - offset >= MAX_RECORD_BYTES) throw tooLarge();
    const chunk = await readBytes(file, from, Math.min(size, from + CHUNK_BYTES));
    const end = chunk.indexOf(NEWLINE);
    chunks.push(end === -1 ? chunk : chunk.subarray(0, end));
    if (end !== -1) break;
  }
  return Buffer.concat(chunks);
}

/** Codex logs the pictures in the message to the model, before the item that the chat shows. */
async function readRecordBefore(file: FileHandle, offset: number, mark: string): Promise<Buffer | null> {
  let found: Buffer | null = null;
  await scanBackward(file, offset, (record) => {
    if (record.includes(mark)) found = record;
    return found !== null || record.includes('"UserMessage"');
  }, { budget: MAX_RECORD_BYTES, oneAtLeast: false });
  return found;
}

/** Null when the log of the session has no such picture. */
export async function readChatImage(session: SessionState, { logId, offset, index }: ChatImageRef): Promise<Result<Buffer | null>> {
  try {
    const provider = CHAT_PROVIDERS.get(session.provider);
    const path = await provider?.resolveLogPath(session) ?? null;
    if (!provider || !path || basename(path, ".jsonl") !== logId) return ok(null);
    const file = await openLog(path);
    if (!file) return ok(null);
    try {
      const own = await readRecord(file, offset, (await file.stat()).size);
      const record = own && provider.imageMark ? await readRecordBefore(file, offset, provider.imageMark) : own;
      if (!own || !record) return ok(null);
      const images = provider.imagesOf(JSON.parse(record.toString("utf-8")));
      const isOfPrompt = provider.parseLine(own.toString("utf-8")).contents.some((item) => item.kind === "user" && item.images === images.length);
      return ok(isOfPrompt && images[index] ? Buffer.from(images[index], "base64") : null);
    } finally {
      await file.close();
    }
  } catch (e) {
    return toErr(e);
  }
}
