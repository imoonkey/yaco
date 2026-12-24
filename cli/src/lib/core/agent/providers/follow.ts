/** Apart from output.ts, because no exported module may poll. -> See: rule 3 in
 * doc/main/cli/exports.md */

import { stat } from "node:fs/promises";
import { NEWLINE, readRange } from "./output.ts";
import type { AgentOutputEvent } from "./types.ts";

export type FollowEndReason = "final" | "max-lifetime" | "error";

/** `nextOffset` is just past the last complete line, so a reader can go on from there. */
export type FollowFrame =
  | { type: "event"; event: AgentOutputEvent; nextOffset: number }
  | { type: "end"; reason: FollowEndReason; nextOffset: number };

export interface FollowParams {
  sourcePath: string;
  startOffset: number;
  classify: (line: string) => AgentOutputEvent | null;
  emit: (frame: FollowFrame) => void;
  pollMs?: number;
  maxLifetimeMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: { aborted: boolean };
  /** For a session that died after its last record and before the newline. Not for a live stream,
   * where a partial line can still grow. */
  flushPendingOnEnd?: boolean;
}

export const DEFAULT_POLL_MS = 250;
export const DEFAULT_MAX_LIFETIME_MS = 30 * 60_000;

export async function followOutput(p: FollowParams): Promise<void> {
  const pollMs = p.pollMs ?? DEFAULT_POLL_MS;
  const maxLifetimeMs = p.maxLifetimeMs ?? DEFAULT_MAX_LIFETIME_MS;
  const now = p.now ?? (() => Date.now());
  const sleep = p.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();

  // A value that is not finite would make `nextOffset` null.
  let readPos =
    Number.isFinite(p.startOffset) && p.startOffset > 0 ? Math.floor(p.startOffset) : 0;
  let lineOffset = readPos;
  let pending: Buffer = Buffer.alloc(0);

  const end = (reason: FollowEndReason) => {
    // An incomplete record parses to null, so this is safe during a write.
    if (p.flushPendingOnEnd && pending.length > 0) {
      const line = pending.toString("utf-8").replace(/\r$/, "").trim();
      if (line) {
        const event = p.classify(line);
        if (event) p.emit({ type: "event", event, nextOffset: lineOffset + pending.length });
      }
    }
    p.emit({ type: "end", reason, nextOffset: lineOffset });
  };

  while (true) {
    if (p.signal?.aborted) return end("max-lifetime");
    if (now() - start >= maxLifetimeMs) return end("max-lifetime");

    let size: number;
    try {
      size = (await stat(p.sourcePath)).size;
    } catch {
      return end("error");
    }

    if (size < readPos) {
      // The file was truncated or rotated.
      readPos = 0;
      lineOffset = 0;
      pending = Buffer.alloc(0);
    }
    if (size <= readPos) {
      await sleep(pollMs);
      continue;
    }

    let chunk: Buffer;
    try {
      chunk = await readRange(p.sourcePath, readPos, size);
    } catch {
      // The file can go between `stat` and the read. A throw would corrupt the NDJSON stream.
      return end("error");
    }
    readPos += chunk.length;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;

    let nl: number;
    while ((nl = pending.indexOf(NEWLINE)) >= 0) {
      const lineBuf = pending.subarray(0, nl);
      lineOffset += nl + 1;
      pending = pending.subarray(nl + 1);
      const line = lineBuf.toString("utf-8").replace(/\r$/, "").trim();
      if (!line) continue;
      const event = p.classify(line);
      if (!event) continue;
      p.emit({ type: "event", event, nextOffset: lineOffset });
      if (event.kind === "final") return end("final");
    }
  }
}
