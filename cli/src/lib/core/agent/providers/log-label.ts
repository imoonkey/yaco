/** The label of a session from its log: the first prompt of the user. -> See:
 * `doc/main/cli/providers.md#session-summaries` */

import { open } from "node:fs/promises";
import { inboxMessage, isPeerRecord } from "../agent-message.ts";
import { extractUserText, firstMeaningfulMessage } from "./prompt-label.ts";

const NEWLINE = 0x0a;

/** The loop yields between two chunks, because a log can have tens of megabytes. -> See:
 * `test/bench/summary-stall.ts` */
const SCAN_CHUNK_BYTES = 256 * 1024;
/** The first read. Most logs have the label here, and History reads 200 of them. */
const HEAD_BYTES = 16 * 1024;

/** One record is parsed in one go, about 2 ms for each MB, so a larger one is skipped. The
 * largest user record in 1.15 GB of real logs has 0.85 MB. */
const MAX_RECORD_BYTES = 4 * 1024 * 1024;

type TextsOfLine = (line: string) => string[];

function claudeTexts(line: string): string[] {
  try {
    const entry = JSON.parse(line);
    if (entry.type !== "user" || entry.isCompactSummary || !entry.message?.content) return [];
    const text = extractUserText(entry.message.content);
    if (isPeerRecord(entry)) return [inboxMessage(text) ?? ""];
    return entry.isMeta ? [] : [text];
  } catch {
    return [];
  }
}

export const claudeLogLabel = (path: string, handle?: string, maxBytes?: number): Promise<string | null> =>
  firstLabelInLog(path, claudeTexts, handle, maxBytes);

class PendingRecord {
  #parts: Buffer[] = [];
  #bytes = 0;

  push(part: Buffer): void {
    this.#bytes += part.length;
    if (this.#bytes > MAX_RECORD_BYTES) this.#parts.length = 0;
    else this.#parts.push(Buffer.from(part));
  }

  get empty(): boolean {
    return this.#bytes === 0;
  }

  take(tail: Buffer): string | null {
    const bytes = this.#bytes + tail.length;
    const parts = this.#parts;
    this.#parts = [];
    this.#bytes = 0;
    if (bytes > MAX_RECORD_BYTES) return null;
    return parts.length === 0
      ? tail.toString("utf-8")
      : Buffer.concat([...parts, tail]).toString("utf-8");
  }
}

/** Splits at newline bytes, which are never a part of another UTF-8 character, so a character
 * across two chunks stays whole. */
export async function firstLabelInLog(
  path: string,
  textsOf: TextsOfLine,
  handle?: string,
  maxBytes = Infinity,
): Promise<string | null> {
  let file;
  try {
    file = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const size = Math.min((await file.stat()).size, maxBytes);
    const buffer = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
    const pending = new PendingRecord();
    let offset = 0;

    while (offset < size) {
      const chunkEnd = offset < HEAD_BYTES ? HEAD_BYTES : offset - (offset % SCAN_CHUNK_BYTES) + SCAN_CHUNK_BYTES;
      const { bytesRead } = await file.read(buffer, 0, Math.min(chunkEnd, size) - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;

      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
        const line = pending.take(chunk.subarray(start, nl));
        start = nl + 1;
        if (line === null) continue;
        const label = firstMeaningfulMessage(textsOf(line), handle);
        if (label) return label;
      }
      if (start < bytesRead) pending.push(chunk.subarray(start));
      if (offset < size) await new Promise<void>((resolve) => setImmediate(resolve));
    }

    if (pending.empty) return null;
    const line = pending.take(EMPTY);
    return line === null ? null : firstMeaningfulMessage(textsOf(line), handle);
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

const EMPTY = Buffer.alloc(0);
