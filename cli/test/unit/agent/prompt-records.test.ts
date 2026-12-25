/** The prompt records and the status that they keep, driven by the hook payloads of real
 *  sessions through the real hook handler. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runHookEventForSession, type HookInput } from "../../../src/lib/core/agent/hook-event.ts";
import { cleanupOrphans, deleteState, readState, renameState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { applyPromptEvent, readOpenPromptsSync, readResultsSync, saveResult } from "../../../src/lib/core/agent/prompt-store.ts";
import { promptDir, readOpenPrompts } from "../../../src/lib/core/agent/prompts.ts";

vi.mock("../../../src/lib/core/sleep.ts", () => ({ sleepSync: () => {} }));

type Payload = HookInput & { at: number; hook_event_name: string };
const recorded = (provider: string): Payload[] =>
  readFileSync(new URL(`../../fixtures/prompt-hooks/${provider}-hooks.jsonl`, import.meta.url), "utf-8")
    .trim().split("\n").map((line) => JSON.parse(line) as Payload);

const HANDLE = "worker";
const STATE: SessionState = {
  handle: HANDLE, provider: "claude", sessionPath: "/tmp/prompt-records", pid: 1, sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  status: "processing", createdAt: "2026-12-23T00:00:00.000Z",
};
const ENV = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-prompts-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  writeState(STATE);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

const fire = (payload: Partial<HookInput> & { hook_event_name: string }) =>
  runHookEventForSession(readState(HANDLE)!, payload.hook_event_name, payload);
const open = () => readOpenPromptsSync(HANDLE, STATE.createdAt).open;
const now = () => readState(HANDLE)!;

const pre = (command: string, id: string, agent?: string) =>
  ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id, agent_id: agent });
const ask = (command: string, agent?: string) =>
  ({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command, description: "why" }, agent_id: agent });
const post = (id: string, agent?: string) =>
  ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: id, agent_id: agent });

describe.each(["claude", "codex"])("the recorded hooks of %s", (provider) => {
  it("each question gives one record that can be answered, and its end removes it", async () => {
    const events = recorded(provider);
    let questions = 0;
    for (const [i, event] of events.entries()) {
      if (event.hook_event_name !== "PreToolUse" || !JSON.stringify(event.tool_input).includes('"questions"')) continue;
      questions++;
      await fire(event);
      if (events[i + 1]!.hook_event_name === "PermissionRequest") await fire(events[i + 1]!);
      expect(open()).toEqual([expect.objectContaining({ input: event.tool_input, toolUseId: event.tool_use_id })]);
      expect(open()[0]).not.toHaveProperty("terminalOnly");
      expect(now()).toMatchObject({ status: "blocked", blockReason: "question" });
      await fire({ hook_event_name: "PostToolUse", tool_name: event.tool_name, tool_use_id: event.tool_use_id });
      expect(open()).toEqual([]);
      expect(now().status).toBe("processing");
    }
    expect(questions).toBe(provider === "claude" ? 7 : 5);
  });

  it("two subagents that ask at once stay `blocked` until both are answered", async () => {
    const events = recorded(provider);
    const lastWithTwo = events.findLastIndex((e) => e.hook_event_name === "PermissionRequest"
      && JSON.stringify(e.tool_input).includes("echo two"));
    const [from, first, second] = provider === "claude"
      ? [71, "echo one >> p6.txt", "echo two >> p6.txt"] : [41, "echo one >> p6.txt", "echo two >> p6.txt"];
    for (const event of events.slice(from, lastWithTwo + 1)) await fire(event);
    expect(open().map((r) => (r.input as { command: string }).command)).toEqual([first, second]);
    expect(now()).toMatchObject({ status: "blocked", notice: `Bash: ${first}` });

    // The first one is approved; then the turn of the main agent ends.
    for (const event of events.slice(lastWithTwo + 1, lastWithTwo + 3)) await fire(event);
    await fire({ hook_event_name: "Stop" });
    expect(open()).toHaveLength(1);
    expect(now()).toMatchObject({ status: "blocked", blockReason: "permission", notice: `Bash: ${second}` });
  });
});

describe("the event table", () => {
  it("a late PostToolUse of an equal earlier call does not remove the record", async () => {
    await fire(pre("echo same", "1"));
    await fire(ask("echo same"));
    await fire(post("0"));
    expect(open()).toHaveLength(1);
    expect(now().status).toBe("blocked");
    await fire(post("1"));
    expect(open()).toEqual([]);
    expect(now().status).toBe("processing");
  });

  it("the record has the input of the PermissionRequest", async () => {
    await fire(pre("echo same", "1"));
    expect(open()).toEqual([]);
    await fire(ask("echo same"));
    expect(open()).toEqual([expect.objectContaining({ input: { command: "echo same", description: "why" }, toolUseId: "1" })]);
  });

  it.each([
    ["another PreToolUse", pre("ls", "2")],
    ["another PermissionRequest", ask("ls")],
  ])("%s while one is open leaves a marker that no hook of a call removes", async (_, event) => {
    await fire(pre("echo a", "1"));
    await fire(ask("echo a"));
    const { id } = open()[0]!;
    await fire(event);
    const [marker] = open();
    expect(marker).toMatchObject({ terminalOnly: true });
    expect(marker!.id).not.toBe(id);
    for (const next of [post("1"), post("2"), pre("pwd", "3"), ask("pwd")]) await fire(next);
    expect(open()).toEqual([marker]);
    await fire({ hook_event_name: "Stop" });
    expect(open()).toEqual([]);
    expect(now().status).toBe("idle");
  });

  const askFirst = (command: string) => ({ ...ask(command), tool_input: { command } });

  it.each([["a long call", "x".repeat(5000)], ["a call that an older version kept as its hash", "ls"]])("knows %s", async (_, command) => {
    await fire(pre(command, "1"));
    const path = join(promptDir(HANDLE), "_main.json");
    const call = createHash("sha256").update(JSON.stringify(["Bash", command])).digest("hex");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), call }));
    await fire(ask(command));
    expect(open()).toMatchObject([{ toolUseId: "1" }]);
    expect(open()[0]!.terminalOnly).toBeUndefined();
  });

  it("a PermissionRequest that comes before its PreToolUse waits for it", async () => {
    await fire(askFirst("echo a"));
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
    await fire(pre("echo a", "1"));
    expect(open()).toEqual([expect.objectContaining({ input: { command: "echo a" }, toolUseId: "1" })]);
    expect(open()[0]).not.toHaveProperty("terminalOnly");
    expect(now().status).toBe("blocked");
    await fire(post("1"));
    expect(open()).toEqual([]);
  });

  it.each([
    ["the PreToolUse of another call", [pre("ls", "2")]],
    ["the PreToolUse of a call with another input", [{ ...pre("echo a", "2"), tool_input: { command: "echo a", description: "x" } }]],
    ["the PreToolUse of another tool with that input", [{ ...pre("echo a", "2"), tool_name: "Check" }]],
    ["another request before its own PreToolUse", [ask("echo a"), pre("echo a", "1")]],
    ["the end of its call", [post("1")]],
    ["its failure", [{ ...post("1"), hook_event_name: "PostToolUseFailure" }]],
  ])("a PermissionRequest that comes first and then %s leaves a marker", async (_, events) => {
    await fire(askFirst("echo a"));
    for (const event of events) await fire(event);
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
    await fire(pre("echo a", "3"));
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
    expect(open()[0]).not.toHaveProperty("toolUseId");
  });

  it("a request that comes first and is too large to keep stays for Terminal", async () => {
    const large = "x".repeat(70_000);
    await fire(askFirst(large));
    await fire(pre(large, "1"));
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
  });

  it("a request to edit a file is not the one of an earlier edit of that file", async () => {
    const edit = (event: string, text: string, id?: string) =>
      ({ hook_event_name: event, tool_name: "Edit", tool_input: { file_path: "/a", old_string: "x", new_string: text }, tool_use_id: id });
    for (const events of [
      [edit("PermissionRequest", "b"), edit("PreToolUse", "a", "1"), edit("PostToolUseFailure", "a", "1"), edit("PreToolUse", "b", "2")],
      [edit("PreToolUse", "a", "1"), edit("PermissionRequest", "b"), edit("PostToolUseFailure", "a", "1"), edit("PreToolUse", "b", "2")],
    ]) {
      await fire({ hook_event_name: "UserPromptSubmit" });
      for (const event of events) await fire(event);
      expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
    }
  });

  it("the end of the turn of the main agent keeps the record of a subagent", async () => {
    await fire(pre("echo a", "1", "sub-1"));
    await fire(ask("echo a", "sub-1"));
    for (const hook_event_name of ["Stop", "UserPromptSubmit"]) await fire({ hook_event_name });
    expect(open()).toHaveLength(1);
    expect(now().status).toBe("blocked");
  });

  it("an open prompt does not start a new status edge", async () => {
    await fire(pre("echo a", "1", "sub-1"));
    await fire(ask("echo a", "sub-1"));
    writeState({ ...now(), statusEnteredAt: "2026-12-23T00:00:01.000Z" });
    const before = statSync(join(dir, "sessions", "worker.json")).mtimeMs;
    await fire(pre("ls", "2"));
    await fire(post("2"));
    expect(now()).toMatchObject({ status: "blocked", statusEnteredAt: "2026-12-23T00:00:01.000Z" });
    expect(statSync(join(dir, "sessions", "worker.json")).mtimeMs).toBe(before); // Its age counts for the stale check.
  });

  it("an agent id that is no file name gets a record for Terminal only", async () => {
    await fire({ ...pre("ls", "1"), agent_id: "../../evil" });
    expect(open()).toEqual([]);
    await fire({ ...ask("ls"), agent_id: "../../evil" });
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true })]);
    expect(readdirSync(promptDir(HANDLE))).toEqual(["_unknown.json"]);
  });

  it("a large input is not kept, but its call still pairs and ends", async () => {
    const large = "x".repeat(70_000);
    await fire(pre(large, "1"));
    await fire(ask(large));
    expect(open()).toEqual([expect.objectContaining({ terminalOnly: true, toolUseId: "1" })]);
    expect(open()[0]).not.toHaveProperty("input");
    await fire(post("1"));
    expect(open()).toEqual([]);
  });

  it("a rejected Stop does not remove the record", async () => {
    await fire(pre("echo a", "1"));
    const pending = fire({ hook_event_name: "Stop" });
    writeState({ ...now(), statusEnteredAt: "2026-12-23T00:00:09.000Z" });
    await pending;
    expect(existsSync(join(promptDir(HANDLE), "_main.json"))).toBe(true);
  });
});

describe("the files", () => {
  beforeEach(async () => {
    await fire(pre("echo secret", "1"));
    await fire(ask("echo secret"));
  });

  it("only the user can read a record", () => {
    expect(statSync(join(promptDir(HANDLE), "_main.json")).mode & 0o777).toBe(0o600);
  });

  it("a record of an earlier session is ignored", async () => {
    writeState({ ...STATE, createdAt: "2026-12-24T00:00:00.000Z" });
    expect((await readOpenPrompts(HANDLE, "2026-12-24T00:00:00.000Z")).open).toEqual([]);
    await fire({ hook_event_name: "PostToolUse", tool_use_id: "9" });
    expect(now().status).toBe("processing");
  });

  it("an unreadable file, or too many, make the list incomplete", async () => {
    writeFileSync(join(promptDir(HANDLE), "sub.json"), "{");
    expect(readOpenPromptsSync(HANDLE, STATE.createdAt).complete).toBe(false);
    expect((await readOpenPrompts(HANDLE, STATE.createdAt)).complete).toBe(false);
    rmSync(join(promptDir(HANDLE), "sub.json"));
    for (let i = 0; i < 32; i++) applyPromptEvent(HANDLE, STATE.createdAt, { event: "PreToolUse", tool: "Bash", agentId: `a${i}` });
    expect(readOpenPromptsSync(HANDLE, STATE.createdAt).complete).toBe(false);
    expect((await readOpenPrompts(HANDLE, STATE.createdAt)).complete).toBe(false);
  });

  it("a record of a subagent names it", async () => {
    for (const agentId of ["a1", undefined, "not/an id"]) {
      applyPromptEvent(HANDLE, STATE.createdAt, { event: "PreToolUse", tool: "AskUserQuestion", agentId, agentType: "Explore" });
    }
    const ids = (await readOpenPrompts(HANDLE, STATE.createdAt)).open.map(({ agentId }) => agentId);
    expect(ids.filter(Boolean)).toEqual(["a1"]);
    expect(open().map(({ agentId }) => agentId).filter(Boolean)).toEqual(["a1"]);
  });

  it("they follow a rename, and go with the session", () => {
    renameState(HANDLE, "other", { ...now() });
    expect(readOpenPromptsSync("other", STATE.createdAt).open).toHaveLength(1);
    expect(existsSync(promptDir(HANDLE))).toBe(false);
    deleteState("other");
    expect(existsSync(promptDir("other"))).toBe(false);
  });

  it("the cleanup removes those whose session left without a kill", () => {
    mkdirSync(promptDir("gone"), { recursive: true });
    cleanupOrphans();
    expect(readdirSync(join(dir, "prompts"))).toEqual([HANDLE]);
  });

  it("the results outlive the records, up to twenty", () => {
    const { id } = open()[0]!;
    const result = (key: string) => ({ id: key, answers: [], state: "confirmed" as const });
    saveResult(HANDLE, STATE.createdAt, id, result(id));
    for (let i = 0; i < 25; i++) saveResult(HANDLE, STATE.createdAt, `r${i}`, result(`r${i}`));
    const ids = readResultsSync(HANDLE).map((held) => held.id);
    expect(ids).toHaveLength(21); // And the one of the open prompt.
    expect(ids).toContain(id);
    expect(ids).toContain("r24");
    expect(ids).not.toContain("r3");
  });
});

it("hooks that run at the same time lose no record and no status", async () => {
  const bin = new URL("../../../bin/yaco.mjs", import.meta.url).pathname;
  const run = promisify(execFile);
  // The session id of the payload names the session; no tmux is involved.
  const hook = (payload: { hook_event_name: string }) => {
    const child = run(process.execPath, [bin, "agent", "hook-event", payload.hook_event_name], {
      env: { ...process.env, YACO_HOME: dir, TMUX: "", TMUX_PANE: "" },
    });
    child.child.stdin!.end(JSON.stringify({ ...payload, session_id: STATE.sessionId }));
    return child;
  };
  writeState(STATE);
  const agents = ["a1", "a2", "a3", "a4", "a5", "a6"];
  await Promise.all(agents.map((agent) => hook(pre("echo one", agent, agent))));
  await Promise.all([
    ...agents.map((agent) => hook(ask("echo one", agent))),
    hook({ hook_event_name: "UserPromptSubmit" }),
  ]);
  expect(open()).toHaveLength(agents.length);
  expect(open().every((record) => !record.terminalOnly)).toBe(true);
  expect(now().status).toBe("blocked");
  await Promise.all(agents.map((agent) => hook(post(agent, agent))));
  expect(open()).toEqual([]);
  expect(now().status).toBe("processing");
});

it("a damaged results file stops no hook and no later answer", async () => {
  await fire(pre("git push", "t1"));
  await fire(ask("git push"));
  const file = join(promptDir(HANDLE), "_results.json");
  writeFileSync(file, '[{"id": "x"');
  await fire(post("t1"));
  expect(open()).toEqual([]);
  expect(now().status).toBe("processing");
  saveResult(HANDLE, STATE.createdAt, "y", { id: "y", decision: "allow", state: "confirmed" });
  expect(readResultsSync(HANDLE)).toMatchObject([{ id: "y" }]);
});

it("a folder that is not there has no prompts, and one that cannot be read is not known", async () => {
  expect(await readOpenPrompts("nobody", STATE.createdAt)).toEqual({ open: [], complete: true });
  mkdirSync(join(promptDir("broken"), ".."), { recursive: true });
  writeFileSync(promptDir("broken"), "");
  expect(await readOpenPrompts("broken", STATE.createdAt)).toEqual({ open: [], complete: false });
});
