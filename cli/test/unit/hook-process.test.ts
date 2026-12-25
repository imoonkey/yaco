/** `yaco agent hook-event` as the process that a provider starts. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_ENTRY } from "../helpers/cli-process.ts";

const HANDLE = "worker";
const SESSION = "00000000-0000-4000-8000-000000000001";
const TURN = "turn-1";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-hook-process-"));
  mkdirSync(join(root, "sessions"));
  writeState({ status: "processing" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const statePath = () => join(root, "sessions", `${HANDLE}.json`);
const readState = () => JSON.parse(readFileSync(statePath(), "utf-8"));
const writeState = (change: object) => writeFileSync(statePath(), JSON.stringify({
  handle: HANDLE, provider: "claude", sessionPath: root, pid: 0, sessionId: SESSION,
  createdAt: "2026-01-01T00:00:00.000Z", ...change,
}));

function hook(event: string, payload: object, nodeArgs: string[] = []) {
  // Not the pane and the session id of the shell that runs the suite.
  const { TMUX: _, TMUX_PANE: __, CLAUDE_CODE_SESSION_ID: ___, ...env } = process.env;
  return spawnSync(process.execPath, [...nodeArgs, CLI_ENTRY, "agent", "hook-event", event], {
    encoding: "utf-8", env: { ...env, HOME: root, YACO_HOME: root },
    input: JSON.stringify({ session_id: SESSION, prompt_id: TURN, ...payload }),
  });
}

const CALL = { tool_name: "Bash", tool_use_id: "call-1", tool_input: { command: "ls" } };

describe("the hook process", () => {
  it.each(["PreToolUse", "PostToolUse"])("loads no module that a %s does not need", (event) => {
    const list = join(root, "loaded.json");
    const preload = join(root, "preload.cjs");
    writeFileSync(preload, `process.on("exit", () => process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(list)}, JSON.stringify(process.moduleLoadList)))`);

    expect(hook(event, CALL, ["--require", preload]).status).toBe(0);
    const loaded: string[] = JSON.parse(readFileSync(list, "utf-8"));
    expect(loaded).toContain("NativeModule fs");
    expect(loaded.filter((name) => /^NativeModule (crypto|child_process|sqlite|stream|fs\/promises)$/.test(name))).toEqual([]);
  });

  it("applies the events of a turn", () => {
    const running = () => readdirSync(join(root, "running", HANDLE));
    hook("UserPromptSubmit", {});
    expect(readState()).toMatchObject({ status: "processing", turn: { id: TURN } });
    hook("PreToolUse", CALL);
    expect(running()).toEqual([`${TURN}.call-1.json`]);
    hook("PostToolUse", CALL);
    expect(running()).toEqual([]);
    const log = join(root, "log.jsonl");
    writeFileSync(log, `${JSON.stringify({ type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "All done." }] } })}\n`);
    hook("Stop", { transcript_path: log });
    expect(readState()).toMatchObject({ status: "idle", notice: "All done.", pastTurns: [TURN] });
  });

  it("finds the session of a new id from the ancestors of the process", () => {
    writeState({ status: "idle", pid: process.pid });
    hook("UserPromptSubmit", { session_id: "00000000-0000-4000-8000-000000000002" });
    expect(readState().status).toBe("processing");
  });
});
