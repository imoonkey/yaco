/** The order of looks, pastes and Enter, over a fake tmux that records its calls. */

import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteSession, writeState, type SessionState } from "../../src/lib/core/agent/session-state.ts";
import { sendKeys } from "../../src/lib/core/agent/tmux.ts";

const PATH = process.env["PATH"];
const STATE: SessionState = {
  handle: "fake", provider: "claude", sessionPath: "/p", pid: process.pid, sessionId: "s", status: "idle",
  createdAt: "2026-01-01T00:00:00.000Z",
};
let dir: string;
const calls = () => {
  const log = join(dir, "calls");
  return existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n") : [];
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-send-keys-"));
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\necho "$1" >> "${dir}/calls"\ncat > /dev/null\n`);
  chmodSync(join(dir, "tmux"), 0o755);
  process.env["PATH"] = `${dir}:${PATH}`;
  process.env["YACO_AGENT_SESSIONS_DIR"] = join(dir, "sessions");
  writeState(STATE);
});
afterEach(() => {
  process.env["PATH"] = PATH;
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  rmSync(dir, { recursive: true, force: true });
});

const PASTED = ["load-buffer", "paste-buffer", "load-buffer", "paste-buffer"];
const LOOK = "capture-pane";

it("looks before each paste and before the Enter", () => {
  const looks: [boolean, number][] = [];
  sendKeys("fake", "one\ntwo", (pasted) => { looks.push([pasted, calls().length]); });
  expect(looks).toEqual([[false, 1], [true, 3], [true, 5]]);
  expect(calls()).toEqual([...PASTED, LOOK, "send-keys"]);
});

it("presses no Enter when the last look throws", () => {
  let look = 0;
  expect(() => sendKeys("fake", "one\ntwo", () => { if (++look === 3) throw new Error("a dialog opened"); }))
    .toThrow("a dialog opened");
  expect(calls()).toEqual([...PASTED, LOOK]);
});

it("pastes nothing more when a look throws", () => {
  expect(() => sendKeys("fake", "one\ntwo", (pasted) => { if (pasted) throw new Error("a dialog opened"); }))
    .toThrow("a dialog opened");
  expect(calls()).toEqual(["load-buffer", "paste-buffer", "load-buffer", "delete-buffer"]);
});

it("looks before each image too, and pastes a path as one", () => {
  const looks: [boolean, number][] = [];
  const path = `/u/${"long".repeat(200)}.png`;
  sendKeys("fake", "one", (pasted, images) => { looks.push([pasted, images]); }, [path, "/u/b.png"]);
  expect(looks).toEqual([[false, 0], [true, 0], [true, 1], [true, 2]]);
  expect(calls()).toEqual([...Array(3).fill(["load-buffer", "paste-buffer"]).flat(), LOOK, "send-keys"]);
});

it("sends nothing when the session ended", () => {
  deleteSession(STATE);
  expect(() => sendKeys("fake", "one", () => {})).toThrow('the agent of "fake" ended');
  expect(calls()).toEqual(["load-buffer", "delete-buffer"]);
});

it("sends nothing to the shell that an agent of the user left in its pane", () => {
  writeState({ ...STATE, pane: "%7", pid: spawnSync("true").pid });
  expect(() => sendKeys("fake", "one", () => {})).toThrow('the agent of "fake" ended');
  expect(calls()).toEqual(["load-buffer", "delete-buffer"]);
});
