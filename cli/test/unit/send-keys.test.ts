/** The order of looks, pastes and Enter, over a fake tmux that records the commands of each start. */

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
  writeFileSync(join(dir, "tmux"), `#!/bin/sh
line="$1"; next=
for arg in "$@"; do [ -n "$next" ] && line="$line $arg"; next=; [ "$arg" = ";" ] && next=1; done
echo "$line" >> "${dir}/calls"
cat > /dev/null
`);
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

const LOOK = "capture-pane";
const FIRST = `load-buffer ${LOOK}`;
const NEXT = `paste-buffer ${FIRST}`;
const PASTED = [FIRST, NEXT, "paste-buffer"];
/** Two lines are one paste. */
const TEXT = "one\ntwo\nthree";

it("looks before each paste and before the Enter", () => {
  const looks: [string, number][] = [];
  sendKeys("fake", TEXT, (typed) => { looks.push([typed, calls().length]); });
  expect(looks).toEqual([["", 1], ["one\ntwo\n", 2], [TEXT, 4]]);
  expect(calls()).toEqual([...PASTED, LOOK, "send-keys"]);
});

it("presses no Enter when the last look throws", () => {
  let look = 0;
  expect(() => sendKeys("fake", TEXT, () => { if (++look === 3) throw new Error("a dialog opened"); }))
    .toThrow("a dialog opened");
  expect(calls()).toEqual([...PASTED, LOOK]);
});

it("pastes nothing more when a look throws", () => {
  expect(() => sendKeys("fake", TEXT, (pasted) => { if (pasted) throw new Error("a dialog opened"); }))
    .toThrow("a dialog opened");
  expect(calls()).toEqual([FIRST, NEXT, "delete-buffer"]);
});

it("looks before each image too, and pastes a path as one", () => {
  const looks: [string, number][] = [];
  const path = `/u/${"long".repeat(200)}.png`;
  sendKeys("fake", "one", (typed, images) => { looks.push([typed, images]); }, [path, "/u/b.png"]);
  expect(looks).toEqual([["", 0], ["one", 0], ["one", 1], ["one", 2]]);
  expect(calls()).toEqual([FIRST, NEXT, NEXT, "paste-buffer", LOOK, "send-keys"]);
});

it("sends nothing when the session ended", () => {
  deleteSession(STATE);
  expect(() => sendKeys("fake", "one", () => {})).toThrow('the agent of "fake" ended');
  expect(calls()).toEqual([FIRST, "delete-buffer"]);
});

it("sends nothing to the shell that an agent of the user left in its pane", () => {
  writeState({ ...STATE, pane: "%7", pid: spawnSync("true").pid });
  expect(() => sendKeys("fake", "one", () => {})).toThrow('the agent of "fake" ended');
  expect(calls()).toEqual([FIRST, "delete-buffer"]);
});
