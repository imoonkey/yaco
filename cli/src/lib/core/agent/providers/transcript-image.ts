/** A picture that the user sent, or that the agent read, out of the log. -> See:
 * `doc/main/cli/providers.md#one-record` */

import type { FileHandle } from "node:fs/promises";
import type { Result } from "../../result.ts";
import type { SessionState } from "../model.ts";
import { scanBackward } from "./chat-log.ts";
import { MAX_RECORD_BYTES, withRecord, type ChatRecordRef } from "./transcript-record.ts";

/** Codex logs the pictures in the message to the model, before the item that the chat shows. */
async function readRecordBefore(file: FileHandle, offset: number, mark: string): Promise<Buffer | null> {
  let found: Buffer | null = null;
  await scanBackward(file, offset, (record) => {
    if (record.includes(mark)) found = record;
    return found !== null || record.includes('"UserMessage"');
  }, { budget: MAX_RECORD_BYTES, oneAtLeast: false });
  return found;
}

/** Null when the log has no such picture. */
export function readChatImage(session: SessionState, { index, ...ref }: ChatRecordRef & { index: number }): Promise<Result<Buffer | null>> {
  return withRecord(session, ref, async (own) => {
    const { provider, file, text } = own;
    const item = own.parseLine(text).contents.find((shown) => (shown.kind === "user" || shown.kind === "tool_result" || shown.kind === "pictures") && shown.images);
    if (!item || !("images" in item)) return null;
    const isEarlier = item.kind === "user" && provider.imageMark !== undefined;
    const record = isEarlier ? await readRecordBefore(file, ref.offset, provider.imageMark!) : text;
    const images = record ? provider.imagesOf(JSON.parse(record.toString())) : [];
    return images.length === item.images && images[index] ? Buffer.from(images[index], "base64") : null;
  });
}
