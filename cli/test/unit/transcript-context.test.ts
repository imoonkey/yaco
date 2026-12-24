/** What the context lookup reads: it must not grow with the number of items of a page. */

import { expect, it } from "vitest";
import { contextsOf, type LogRecord } from "../../src/lib/core/agent/providers/transcript-context.ts";

const KB = 1024;
const text = (offset: number): LogRecord => ({ offset, ts: null, cwd: null, contents: [{ kind: "assistant", text: "x" }] });
const other = (offset: number): LogRecord => ({ offset, ts: null, contents: [] });

/** `count` older records of 1 KB before a page of 1000 texts of 1 KB. */
function log(count: number, command?: number) {
  const page = Array.from({ length: 1000 }, (_, i) => text((count + 999 - i) * KB));
  const read: { taken: number; looks: number } = { taken: 0, looks: 0 };
  let next = count - 1;
  const readOlder = async (until: number): Promise<LogRecord[]> => {
    read.looks++;
    const records: LogRecord[] = [];
    while (next >= 0 && records.length < 500) {
      const offset = next-- * KB;
      records.push(offset === command ? { ...other(offset), cwd: "/r/doc" } : other(offset));
      if (offset < until) break;
    }
    read.taken += records.length;
    return records;
  };
  return { page, readOlder, read };
}

it("goes on from the last search when no text has a command in reach", async () => {
  const { page, readOlder, read } = log(12_000);
  const start = performance.now();
  expect(new Set((await contextsOf(page, readOlder)).map(({ cwd }) => cwd))).toEqual(new Set([null]));
  expect(performance.now() - start).toBeLessThan(200);
  expect(read.taken).toBeLessThanOrEqual(8 * KB + 1000);
});

it("finds the one command for all texts, and none before the start of the log", async () => {
  const found = log(4000, 1000 * KB);
  expect(new Set((await contextsOf(found.page, found.readOlder)).map(({ cwd }) => cwd))).toEqual(new Set(["/r/doc"]));
  const none = log(4000);
  expect(new Set((await contextsOf(none.page, none.readOlder)).map(({ cwd }) => cwd))).toEqual(new Set([undefined]));
});
