/** The order of paste, last look and Enter, over a fake tmux that records its calls. */

import { afterEach, beforeEach, expect, it } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendKeys } from "../../src/lib/core/agent/tmux.ts";

const PATH = process.env["PATH"];
let dir: string;
const calls = () => {
  const log = join(dir, "calls");
  return existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n") : [];
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-send-keys-"));
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\necho "$1" >> "${dir}/calls"\ncat >> "${dir}/pasted"\n`);
  chmodSync(join(dir, "tmux"), 0o755);
  process.env["PATH"] = `${dir}:${PATH}`;
});
afterEach(() => {
  process.env["PATH"] = PATH;
  rmSync(dir, { recursive: true, force: true });
});

const PASTED = ["load-buffer", "paste-buffer", "load-buffer", "paste-buffer", "delete-buffer"];

it("looks after the paste and before the Enter", () => {
  let seen: string[] = [];
  sendKeys("fake", "one\ntwo", () => { seen = calls(); });
  expect(seen).toEqual(PASTED);
  expect(calls()).toEqual([...PASTED, "send-keys"]);
});

it("presses no Enter when the look throws", () => {
  expect(() => sendKeys("fake", "one\ntwo", () => { throw new Error("a dialog opened"); })).toThrow("a dialog opened");
  expect(calls()).toEqual(PASTED);
});

it.each([
  ["run $review", "run $review "],
  ["$review", "$review "],
  ["read @src/a.ts", "read @src/a.ts "],
  ["$review the diff", "$review the diff"],
  ["/compact", "/compact"],
  ["mail me@home", "mail me@home"],
])("closes the popup that takes the Enter: %j", (text, pasted) => {
  sendKeys("fake", text);
  expect(readFileSync(join(dir, "pasted"), "utf-8")).toBe(pasted);
});
