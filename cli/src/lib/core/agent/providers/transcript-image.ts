/** A picture that the user sent, or that the agent read, out of the log. -> See:
 * `doc/main/cli/providers.md#one-record` */

import type { FileHandle } from "node:fs/promises";
import type { Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { scanBackward } from "./chat-log.ts";
import { MAX_RECORD_BYTES, readRecord, withRecord, type ChatRecord, type ChatRecordRef } from "./transcript-record.ts";

/** Codex logs the pictures in the message to the model, before the item that the chat shows. */
async function readRecordBefore(file: FileHandle, offset: number, mark: string): Promise<Buffer | null> {
  let found: Buffer | null = null;
  await scanBackward(file, offset, (record) => {
    if (record.includes(mark)) found = record;
    return found !== null || record.includes('"UserMessage"');
  }, { budget: MAX_RECORD_BYTES, oneAtLeast: false });
  return found;
}

/** Codex logs what its agent looked at in the output of the call, after an item for each picture.
 * One call can look at several: those that follow in front of the output are the last ones of it. */
async function readImageAfter({ file, size, provider, text }: ChatRecord, offset: number, mark: string): Promise<string | null> {
  let later = 0;
  let at = offset + Buffer.byteLength(text) + 1;
  while (at < size && at - offset < MAX_RECORD_BYTES) {
    const record = await readRecord(file, at, size);
    if (!record) return null;
    if (record.includes('"UserMessage"')) return null;
    if (record.includes(mark) && record.includes('_call_output"')) return provider.imagesOf(JSON.parse(record.toString("utf-8"))).at(-1 - later) ?? null;
    if (record.includes('"type":"ImageView"')) later++;
    at += record.length + 1;
  }
  return null;
}

/** Null when the log has no such picture. */
export function readChatImage(session: SessionState, { index, ...ref }: ChatRecordRef & { index: number }): Promise<Result<Buffer | null>> {
  return withRecord(session, ref, async (own) => {
    const { provider, file, text } = own;
    const item = own.parseLine(text).contents.find((shown) => (shown.kind === "user" || shown.kind === "tool_result") && shown.images);
    if (!item || !("images" in item)) return null;
    if (item.kind === "tool_result" && provider.imageMark) {
      const image = index === 0 ? await readImageAfter(own, ref.offset, provider.imageMark) : null;
      return image === null ? null : Buffer.from(image, "base64");
    }
    const record = provider.imageMark ? await readRecordBefore(file, ref.offset, provider.imageMark) : text;
    const images = record ? provider.imagesOf(JSON.parse(record.toString())) : [];
    return images.length === item.images && images[index] ? Buffer.from(images[index], "base64") : null;
  });
}
