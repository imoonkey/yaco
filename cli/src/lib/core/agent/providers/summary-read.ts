/** -> See: `doc/main/cli/providers.md#session-summaries`, `doc/main/cli/exports.md` */

import { open } from "node:fs/promises";
import { toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import { isResolvedSessionId } from "../model.ts";
import { NEWLINE, resolveClaudeLogPath, resolveCodexLogPaths } from "./output.ts";
import { extractUserText, firstMeaningfulMessage } from "./prompt-label.ts";
import { codexThreadRow } from "./codex-thread.ts";

export interface SummaryTarget {
  handle: string;
  provider: string;
  sessionId: string;
  sessionPath: string;
}

export interface SessionSummary {
  handle: string;
  sessionId: string;
  provider: string;
  label: string;
}

/** The loop yields between two chunks, because a log can have tens of megabytes. -> See:
 * `test/bench/summary-stall.ts` */
const SCAN_CHUNK_BYTES = 256 * 1024;

/** One record is parsed in one go, about 2 ms for each MB, so a larger one is skipped. The
 * largest user record in 1.15 GB of real logs has 0.85 MB. */
const MAX_RECORD_BYTES = 4 * 1024 * 1024;

const READ_CONCURRENCY = 8;

type TextsOfLine = (line: string) => string[];

/** Null also for a missing or unreadable log: that is no error. */
type ProviderSummary = (target: SummaryTarget) => Promise<string | null>;

function claudeTexts(line: string): string[] {
  try {
    const entry = JSON.parse(line);
    if (entry.type !== "user" || !entry.message?.content) return [];
    return [extractUserText(entry.message.content)];
  } catch {
    return [];
  }
}

async function claudeLabel(target: SummaryTarget): Promise<string | null> {
  if (!target.sessionPath) return null;
  const path = resolveClaudeLogPath(target);
  return path ? firstLabelInLog(path, claudeTexts, target.handle) : null;
}

function codexTexts(line: string): string[] {
  try {
    const entry = JSON.parse(line);
    if (entry.type !== "response_item" || entry.payload?.role !== "user") return [];
    const texts: string[] = [];
    for (const block of entry.payload.content ?? []) {
      if (
        block.type === "input_text" && block.text &&
        !block.text.startsWith("#") && !block.text.startsWith("<")
      ) {
        texts.push(block.text);
      }
    }
    return texts;
  } catch {
    return [];
  }
}

/** Codex sets `title` to the handle at the start, so it comes last. Each day with a rollout is
 * tried: the newest can be a resume that has only a filtered context block. */
async function codexLabel(target: SummaryTarget): Promise<string | null> {
  const row = codexThreadRow(target.sessionId);
  const first = firstMeaningfulMessage([row?.first ?? ""], target.handle);
  if (first) return first;

  for await (const path of resolveCodexLogPaths(target)) {
    const rollout = await firstLabelInLog(path, codexTexts, target.handle);
    if (rollout) return rollout;
  }

  return firstMeaningfulMessage([row?.title ?? ""], target.handle);
}

/** Holds nothing any more when the record is over the cap. */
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

  /** Null when the record is over the cap. */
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
async function firstLabelInLog(
  path: string,
  textsOf: TextsOfLine,
  handle: string,
): Promise<string | null> {
  let file;
  try {
    file = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const { size } = await file.stat();
    const buffer = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);
    const pending = new PendingRecord();
    let offset = 0;

    while (offset < size) {
      const { bytesRead } = await file.read(
        buffer, 0, Math.min(SCAN_CHUNK_BYTES, size - offset), offset,
      );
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

    // A last record without a newline counts too.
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

/** Not `getProvider(id).history`, because no exported module may reach tmux. A Map, because an
 * object also has the keys `toString` and `constructor`. */
const SUMMARY_PROVIDERS = new Map<string, ProviderSummary>([
  ["claude", claudeLabel],
  ["codex", codexLabel],
]);

export function summarizerForProvider(provider: string): ProviderSummary | null {
  return SUMMARY_PROVIDERS.get(provider) ?? null;
}

/** A target without a label is left out: a pending id, a provider with no summarizer, or nothing
 * to say yet. */
export async function readSessionSummaries(
  targets: readonly SummaryTarget[],
): Promise<Result<SessionSummary[]>> {
  try {
    const summaries: SessionSummary[] = [];
    const readable = targets.filter(
      (t) => isResolvedSessionId(t.sessionId) && summarizerForProvider(t.provider),
    );

    for (let i = 0; i < readable.length; i += READ_CONCURRENCY) {
      const chunk = readable.slice(i, i + READ_CONCURRENCY);
      const labels = await Promise.all(
        chunk.map((target) => summarizerForProvider(target.provider)!(target)),
      );
      for (const [n, label] of labels.entries()) {
        if (label === null) continue;
        const target = chunk[n]!;
        summaries.push({
          handle: target.handle,
          sessionId: target.sessionId,
          provider: target.provider,
          label,
        });
      }
    }

    return ok(summaries);
  } catch (e) {
    return toErr(e);
  }
}
