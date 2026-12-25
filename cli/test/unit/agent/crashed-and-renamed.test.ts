/** What a crashed session, a taken name and a blank message answer, against a fake `tmux`. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture } from "../../../src/commands/agent/capture.ts";
import { handleAgent } from "../../../src/commands/agent/index.ts";
import { rename } from "../../../src/commands/agent/rename.ts";
import { exitReportPath, readExitReport, readState, stateDir, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const ENV = { ...process.env };
const STATE: SessionState = {
  handle: "old", provider: "claude", sessionPath: "/p", pid: 0, sessionId: "abc-1", status: "crashed", exitCode: 3,
  createdAt: "2026-01-01T00:00:00.000Z",
};
let root: string;

/** Knows the sessions whose names are in the folder `live`. */
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-crashed-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  Object.assign(process.env, { YACO_HOME: root, HOME: root, PATH: `${root}:${ENV["PATH"]}`, YACO_AGENT_SPAWNED_BY: "user:web" });
  mkdirSync(join(root, "live"));
  writeFileSync(join(root, "tmux"), `#!/bin/bash
echo "$*" >> "${root}/calls"
case "$1" in
  has-session|capture-pane) name="$*"; name="\${name##*=}"; [ -e "${root}/live/\${name%%:*}" ] ;;
  rename-session) name="\${3#=}"; mv "${root}/live/\${name%%:*}" "${root}/live/$4" ;;
esac
`, { mode: 0o755 });
  writeState(STATE);
});
afterEach(() => {
  // In place: a child process does not get the variables of a new object in each version of Node.
  for (const name of Object.keys(process.env)) if (!(name in ENV)) delete process.env[name];
  Object.assign(process.env, ENV);
  rmSync(root, { recursive: true, force: true });
});

const goLive = (name: string) => writeFileSync(join(root, "live", name), "");
const isLive = (name: string) => existsSync(join(root, "live", name));
const report = () => writeFileSync(exitReportPath("old"), `${STATE.createdAt}\n3\nfatal: boom\n`);

describe("a crashed session", () => {
  it.each([
    ["capture", () => capture("old", {})],
    ["send", () => handleAgent(["send", "old", "hello"], { json: true })],
  ])("%s tells how it ended and how to go on", async (_, run) => {
    report();
    await expect(run()).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringMatching(/crashed \(exit 3\)[\s\S]*agent start claude --resume abc-1[\s\S]*fatal: boom/),
    });
  });

  it("has no report of its own: only the exit code", async () => {
    await expect(capture("old", {})).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("exit 3") });
    await expect(capture("other", {})).rejects.toMatchObject({ code: "NOT_FOUND", message: 'Session "other" not found' });
  });
});

describe("rename", () => {
  it("does not take the name of a tmux session that is not of yaco", async () => {
    goLive("shell");
    await expect(rename("old", "shell")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(readState("old")).toEqual(STATE);
  });

  it("does not take the name of another agent", async () => {
    writeState({ ...STATE, handle: "other" });
    await expect(rename("old", "other")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("moves the exit report too", async () => {
    report();
    await rename("old", "new");
    expect(readExitReport("new", STATE.createdAt)).toEqual({ exitCode: 3, output: "fatal: boom" });
    expect(existsSync(exitReportPath("old"))).toBe(false);
  });

  it("gives tmux the old name back when the state cannot move", async () => {
    writeState({ ...STATE, status: "idle" });
    goLive("old");
    const owner = { pid: process.pid, hostname: "another-host", startedAt: "2026-01-01T00:00:00Z", command: "test" };
    mkdirSync(join(stateDir(), ".state-new.lock.d"));
    writeFileSync(join(stateDir(), ".state-new.lock.d", "owner-1.json"), JSON.stringify(owner));
    await expect(rename("old", "new")).rejects.toMatchObject({ code: "LOCK" });
    expect([isLive("old"), isLive("new")]).toEqual([true, false]);
    expect(readState("old")?.handle).toBe("old");
  });
});

it("refuses a message of blanks, which starts no turn", async () => {
  writeState({ ...STATE, status: "idle" });
  goLive("old");
  await expect(handleAgent(["send", "old", " \n"], { json: true })).rejects.toMatchObject({ code: "USAGE" });
  expect(readState("old")?.status).toBe("idle");
  expect(existsSync(join(root, "calls")) && readFileSync(join(root, "calls"), "utf-8")).toBe(false);
});
