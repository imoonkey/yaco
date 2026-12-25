/** A picture that the user sent, or that the agent read, out of the log. -> See:
 * `doc/main/cli/providers.md#one-record` */

import type { FileHandle } from "node:fs/promises";
import type { Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { scanBackward } from "./chat-log.ts";
import { MAX_RECORD_BYTES, readRecords, withRecord, type ChatRecord, type ChatRecordRef } from "./transcript-record.ts";

/** Codex logs the pictures in the message to the model, before the item that the chat shows. */
async function readRecordBefore(file: FileHandle, offset: number, mark: string): Promise<Buffer | null> {
  let found: Buffer | null = null;
  await scanBackward(file, offset, (record) => {
    if (record.includes(mark)) found = record;
    return found !== null || record.includes('"UserMessage"');
  }, { budget: MAX_RECORD_BYTES, oneAtLeast: false });
  return found;
}

/** Codex logs what its agent looked at in the output of the call, after an item for each picture. It
 * logs the items as the reads end, so with several nothing says which picture is whose. */
async function readImageAfter({ file, size, provider, text }: ChatRecord, offset: number, mark: string): Promise<string | null> {
  const from = offset + Buffer.byteLength(text) + 1;
  for await (const record of readRecords(file, from, Math.min(size, from + MAX_RECORD_BYTES))) {
    if (record.includes('"UserMessage"')) return null;
    if (!record.includes('_call_output"') || !record.includes(mark)) continue;
    const images = provider.imagesOf(JSON.parse(record.toString("utf-8")));
    return images.length === 1 ? images[0]! : null;
  }
  return null;
}

/** Null when the log has no such picture. */
export function readChatImage(session: SessionState, { index, ...ref }: ChatRecordRef & { index: number }): Promise<Result<Buffer | null>> {
  return withRecord(session, ref, async (own) => {
    const { provider, file, text } = own;
    const items = own.parseLine(text).contents.flatMap((shown) => ((shown.kind === "user" || shown.kind === "tool_result") && shown.images ? [shown] : []));
    if (items.length === 0) return null;
    if (items[0]!.kind === "tool_result" && provider.imageMark) {
      const image = index === 0 ? await readImageAfter(own, ref.offset, provider.imageMark) : null;
      return image === null ? null : Buffer.from(image, "base64");
    }
    const record = provider.imageMark ? await readRecordBefore(file, ref.offset, provider.imageMark) : text;
    const images = record ? provider.imagesOf(JSON.parse(record.toString())) : [];
    const count = items.reduce((sum, shown) => sum + shown.images!, 0);
    return images.length === count && images[index] ? Buffer.from(images[index], "base64") : null;
  });
}
