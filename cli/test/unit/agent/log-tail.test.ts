/** Which records the last 256 KB of a log give: complete ones only. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastFinalFromTranscript } from "../../../src/lib/core/agent/providers/output.ts";

const TAIL = 256 * 1024;
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "log-tail-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

async function linesOf(text: string): Promise<string[]> {
  const lines: string[] = [];
  writeFileSync(join(dir, "log"), text);
  await lastFinalFromTranscript(join(dir, "log"), (line) => { lines.push(line); return null; });
  return lines;
}

const last = `${"b".repeat(TAIL - 1)}\n`;

it("gives each line of a log that fits", async () => {
  expect(await linesOf("one\n\n two \nthree")).toEqual(["one", "two", "three"]);
});

it("keeps a record that starts where the tail starts", async () => {
  expect(await linesOf(`before the tail\n${last}`)).toEqual([last.trim()]);
});

it("drops a record that is cut", async () => {
  expect(await linesOf(`cut${last}end\n`)).toEqual(["end"]);
});

it("gives nothing for a record that is longer than the tail", async () => {
  expect(await linesOf("c".repeat(TAIL + 10))).toEqual([]);
});
