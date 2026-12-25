/** `start codex --wait` with a fork ends before anything starts. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStart } from "../../../../src/commands/agent/index.ts";
import { listStateHandles } from "../../../../src/lib/core/agent/session-state.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-fork-"));
  for (const name of ["tmux", "codex", "claude"]) {
    writeFileSync(join(dir, name), `#!/bin/sh\ntouch "${dir}/ran"\nexit 1\n`);
    chmodSync(join(dir, name), 0o755);
  }
  vi.stubEnv("PATH", `${dir}:${process.env["PATH"]}`);
  vi.stubEnv("HOME", dir);
  vi.stubEnv("YACO_HOME", join(dir, ".yaco"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const start = (...argv: string[]) => runStart(argv, { json: true });

it.each([
  [["codex", "--name", "x", "--wait", "--", "fork", "abc", "go on"]],
  [["codex", "--name", "x", "--wait", "--", "-m", "gpt", "fork", "--last"]],
])("refuses %j and names the way", async (argv) => {
  await expect(start(...argv)).rejects.toMatchObject({ code: "USAGE", message: expect.stringContaining("send <name> \"message\" --wait") });
  expect(listStateHandles()).toEqual([]);
  expect(existsSync(join(dir, "ran"))).toBe(false);
});

it.each([
  ["without --wait", ["codex", "--", "fork", "abc"]],
  ["as the value of a flag", ["codex", "--wait", "--", "--profile", "fork", "go"]],
  ["as the prompt of Claude", ["claude", "fork", "--wait"]],
])("goes on to the start: %s", async (_what, argv) => {
  await expect(start(...argv)).rejects.toThrow();
  expect(existsSync(join(dir, "ran"))).toBe(true);
});
