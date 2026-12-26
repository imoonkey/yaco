/** The tools that run now: the files that the hooks of a session leave, and their read. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markCrashed } from "../src/commands/agent/mark-crashed.ts";
import { runHookEventForSession, STOP_DEBOUNCE_MS, type HookInput } from "../src/lib/core/agent/hook-event.ts";
import { readBackground } from "../src/lib/core/agent/background.ts";
import { readLiveTurn, runningToolsDir } from "../src/lib/core/agent/live.ts";
import { setStatus, type SessionState } from "../src/lib/core/agent/model.ts";
import {
  cleanupOrphans, deleteState, readState, renameState, statePath, writeState,
} from "../src/lib/core/agent/session-state.ts";

const H = "live-test";
const ORIGINAL = process.env["YACO_AGENT_SESSIONS_DIR"];
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-live-"));
  process.env["YACO_AGENT_SESSIONS_DIR"] = root;
  writeState({
    handle: H, provider: "claude", sessionPath: "/tmp/whatever", pid: 0, sessionId: "s", status: "idle",
    createdAt: "2026-06-01T00:00:00.000Z",
  });
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
  else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIGINAL;
  rmSync(root, { recursive: true, force: true });
});

const hook = (event: string, turn: string, input: HookInput = {}) =>
  runHookEventForSession(readState(H)!, event, { prompt_id: turn, ...input });
const call = (id: string, command = `cmd ${id}`): HookInput => ({ tool_name: "Bash", tool_use_id: id, tool_input: { command } });
const files = () => (existsSync(runningToolsDir(H)) ? readdirSync(runningToolsDir(H)).sort() : []);
const live = () => readLiveTurn(readState(H) as SessionState);
const ids = async () => (await live())?.tools.map((tool) => tool.id);

describe("background work", () => {
  const log = () => join(root, "s.jsonl");
  const count = () => readBackground(readState(H)!, "s", 0, async () => Buffer.alloc(0));
  const stopWith = (turn: string, ...ids: string[]) =>
    hook("Stop", turn, { transcript_path: log(), background_tasks: ids.map((id) => ({ id, type: "shell" })) });
  const start = (turn: string, id: string) =>
    hook("PostToolUse", turn, { transcript_path: log(), tool_name: "Bash", tool_response: { backgroundTaskId: id } });

  it("follows the hooks, and a late Stop tells nothing of it", async () => {
    await hook("SessionStart", "", { transcript_path: log(), source: "startup" });
    await hook("UserPromptSubmit", "A");
    await start("A", "b1");
    expect(await count()).toEqual({ shell: 1 });
    await stopWith("A", "b1", "b2");
    expect(await count()).toEqual({ shell: 2 });
    await hook("UserPromptSubmit", "B");
    await start("B", "b3");
    await stopWith("A");
    expect(await count()).toEqual({ shell: 3 });
    await stopWith("B");
    await start("B", "b4");
    expect(await count()).toEqual({});
  });

  it("the status is written when the log cannot be looked at", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await hook("UserPromptSubmit", "A", { transcript_path: "bad\0path" });
    expect(readState(H)!.status).toBe("processing");
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("background work"));
    errors.mockRestore();
  });
});

describe("a turn", () => {
  it("shows each call from its start to its end, also when several run", async () => {
    await hook("UserPromptSubmit", "A");
    expect((await live())!.tools).toEqual([]);
    await hook("PreToolUse", "A", call("t1", "sleep 8;\n seq 1 30"));
    await hook("PreToolUse", "A", call("t2"));
    expect(await live()).toMatchObject({
      turn: "A", startedAt: readState(H)!.turn!.startedAt,
      tools: [{ id: "t1", tool: "Bash", detail: "sleep 8; seq 1 30" }, { id: "t2" }],
    });
    await hook("PostToolUse", "A", call("t1"));
    expect(await ids()).toEqual(["t2"]);
    await hook("PostToolUseFailure", "A", call("t2"));
    expect(await ids()).toEqual([]);
  });

  it("keeps its clock and its tools over a permission and a queued prompt", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    const before = await live();
    await hook("PermissionRequest", "A", call("t1"));
    expect(readState(H)!.status).toBe("blocked");
    expect(await live()).toEqual(before);
    await hook("UserPromptSubmit", "A");
    expect(await live()).toEqual(before);
  });

  it("leaves no tool after its Stop, also not of a call with no end", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    await hook("Stop", "A");
    expect(await live()).toBeNull();
    expect(files()).toEqual([]);
  });

  it("that a background task starts has no prompt event", async () => {
    await hook("PreToolUse", "A", call("t1"));
    expect(await ids()).toEqual(["t1"]);
  });

  it("is over when something else than a hook says so", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    for (const status of ["idle", "crashed"] as const) {
      const state = readState(H)!;
      setStatus(state, status);
      expect(await readLiveTurn(state)).toBeNull();
    }
    // The fallback of the wrapper writes the status only.
    expect(await readLiveTurn({ ...readState(H)!, status: "crashed" })).toBeNull();
  });
});

describe("two turns", () => {
  it("an interrupted turn, which has no Stop, leaves nothing to the next one", async () => {
    for (const status of ["processing", "idle"]) {
      await hook("UserPromptSubmit", `A-${status}`);
      await hook("PreToolUse", `A-${status}`, call("t1"));
      if (status === "idle") {
        const state = readState(H)!;
        setStatus(state, "idle");
        writeState(state);
        setStatus(state, "processing"); // The hint of a send.
        expect(await readLiveTurn(state)).toBeNull();
      }
      await hook("UserPromptSubmit", `B-${status}`);
      expect(await live()).toMatchObject({ turn: `B-${status}`, tools: [] });
      expect(files()).toEqual([]);
    }
  });

  it("late events of the turn before touch neither the tools nor the clock", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    await hook("UserPromptSubmit", "B");
    await hook("PreToolUse", "B", call("t2"));
    const before = await live();
    await hook("Stop", "A");
    await hook("PostToolUse", "A", call("t2"));
    await hook("PreToolUse", "A", call("t3"));
    expect(await live()).toEqual(before);
    expect(files()).toEqual(["B.t2.json"]);
  });

  it("a PostToolUse after the Stop makes no folder and no turn", async () => {
    await hook("PostToolUse", "A", call("t1"));
    expect(existsSync(runningToolsDir(H))).toBe(false);
    await hook("UserPromptSubmit", "A");
    await hook("Stop", "A");
    await hook("PostToolUse", "A", call("t1"));
    expect(await live()).toBeNull();
  });
});

it("a call that ends in the pause of a Stop does not hold the idle state back", async () => {
  await hook("UserPromptSubmit", "A");
  await hook("PreToolUse", "A", call("t1"));
  // The pause blocks this thread, so the other hook runs in a process of its own. It is
  // loaded before the Stop comes.
  const module = new URL("../src/lib/core/agent/hook-event.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const { runHookEventForSession: run } = await import(${JSON.stringify(module)});
    const { readState } = await import(${JSON.stringify(module.replace("hook-event", "session-state"))});
    process.stdin.once("data", async () => {
      await run(readState("${H}"), "PostToolUse", ${JSON.stringify({ prompt_id: "A", ...call("t1") })});
      console.log(Date.now());
      process.exit();
    });
    console.log("ready");`], { stdio: ["pipe", "pipe", "inherit"] });
  const line = () => new Promise<string>((resolve) => { child.stdout.once("data", (data) => resolve(String(data).trim())); });
  expect(await line()).toBe("ready");
  const done = line();
  const start = Date.now();
  child.stdin.write("go\n");
  await hook("Stop", "A");
  expect(Number(await done) - start).toBeLessThan(STOP_DEBOUNCE_MS);
  expect(readState(H)!.status).toBe("idle");
  expect(files()).toEqual([]);
});

describe("hooks that commit after a newer event", () => {
  // Each hook reads the session before it waits for the lock.
  it("a late end of a call changes neither the question nor the clock of the next turn", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    const seen = readState(H)!;
    await hook("UserPromptSubmit", "B");
    await hook("PreToolUse", "B", call("t2"));
    await hook("PermissionRequest", "B", call("t2"));
    const before = [readState(H), await live()];
    await runHookEventForSession(seen, "PostToolUse", { prompt_id: "A", ...call("t1") });
    expect([readState(H), await live()]).toEqual(before);
  });

  it("the end of a call follows a rename", async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
    const seen = readState(H)!;
    renameState(H, "live-next");
    if (existsSync(statePath(H))) unlinkSync(statePath(H));
    await runHookEventForSession(seen, "PostToolUse", { prompt_id: "A", ...call("t1") });
    expect((await readLiveTurn(readState("live-next")!))!.tools).toEqual([]);
    expect(existsSync(runningToolsDir(H))).toBe(false);
  });

  it("a session that took the name gets nothing", async () => {
    const seen = readState(H)!;
    writeState({ ...seen, createdAt: "2026-07-01T00:00:00.000Z" });
    await runHookEventForSession(seen, "PreToolUse", { prompt_id: "A", ...call("t1") });
    expect(readState(H)!.turn).toBeUndefined();
    expect(files()).toEqual([]);
  });

  it("an agent that crashed since then stays crashed", async () => {
    await hook("UserPromptSubmit", "A");
    const seen = readState(H)!;
    markCrashed(H, 1, seen.createdAt);
    await runHookEventForSession(seen, "PreToolUse", { prompt_id: "A", ...call("t1") });
    expect(readState(H)!.status).toBe("crashed");
    expect(files()).toEqual([]);
  });
});

it("a file that cannot be written does not hold back what the agent asks", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await hook("UserPromptSubmit", "A");
  rmSync(runningToolsDir(H), { recursive: true });
  writeFileSync(runningToolsDir(H), "not a folder");
  const question = { questions: [{ question: "Which color?" }] };
  await hook("PreToolUse", "A", { tool_name: "AskUserQuestion", tool_use_id: "q1", tool_input: question });
  expect(readState(H)).toMatchObject({ status: "blocked", blockReason: "question", notice: "Which color?" });
  await hook("PostToolUse", "A", { tool_name: "AskUserQuestion", tool_use_id: "q1", tool_input: question });
  await hook("Stop", "A");
  expect(readState(H)!.status).toBe("idle");
  expect(error).toHaveBeenCalled();
  expect(String(error.mock.calls)).not.toContain("Which color?");
  error.mockRestore();
});

it("a turn that ends while a subagent asks is over, and the session stays blocked", async () => {
  await hook("UserPromptSubmit", "A");
  await hook("PreToolUse", "A", { ...call("s1"), agent_id: "sub" });
  await hook("PermissionRequest", "A", { ...call("s1"), tool_use_id: undefined, agent_id: "sub" });
  expect(readState(H)!).toMatchObject({ status: "blocked", turn: { id: "A" } });
  await hook("Stop", "A");
  expect(readState(H)!.status).toBe("blocked");
  expect(await live()).toBeNull();
  await hook("UserPromptSubmit", "B");
  expect(await live()).toMatchObject({ turn: "B" });
});

it("a hook of an agent that crashed brings nothing back", async () => {
  await hook("UserPromptSubmit", "A");
  const state = readState(H)!;
  setStatus(state, "crashed");
  writeState(state);
  for (const event of ["PreToolUse", "UserPromptSubmit", "Stop"]) await hook(event, "A", call("t1"));
  expect(readState(H)).toEqual(state);
  expect(files()).toEqual([]);
});

describe("what is written", () => {
  beforeEach(() => hook("UserPromptSubmit", "A"));

  it.each([
    ["a subagent", { ...call("t1"), agent_id: "s1" }],
    ["a bad call id", call("../../x")],
    ["a call id that is too long", call("x".repeat(101))],
    ["a call id with a dot", call("a.b")],
    ["no call id", { tool_name: "Bash" }],
    ["a bad turn id", { ...call("t1"), prompt_id: "../A" }],
  ])("is nothing for %s", async (_, input) => {
    await hook("PreToolUse", "A", input);
    expect(files()).toEqual([]);
  });

  it("only its user can read", async () => {
    await hook("PreToolUse", "A", call("t1"));
    expect(statSync(runningToolsDir(H)).mode & 0o777).toBe(0o700);
    expect(files()).toEqual(["A.t1.json"]);
    expect(statSync(join(runningToolsDir(H), "A.t1.json")).mode & 0o777).toBe(0o600);
  });

  it.each([
    [{ command: "\u001b[31mrg\u001b[0m x" }, "rg x"],
    [{ command: "cd /r && p=src; rg x $p" }, "rg x $p"],
    [{ file_path: "/r/a.ts", old_string: "x" }, "/r/a.ts"],
    [{ pattern: "TODO", path: "src" }, "TODO"],
    [{ command: "*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** Add File: b.ts\n+z\n*** End Patch" }, "a.ts, b.ts"],
    [{ path: "src", pattern: "TODO" }, "TODO"],
    [{ timeout_ms: 5 }, ""],
    [{ session_id: 7, chars: "my password" }, ""],
    [{ command: "x".repeat(5000) }, `${"x".repeat(300)}…`],
  ])("names the call %#", async (tool_input, detail) => {
    await hook("PreToolUse", "A", { ...call("t1"), tool_input });
    expect((await live())!.tools[0]!.detail).toBe(detail);
  });

  it("is not in the state file, which a tool does not change", async () => {
    const before = readFileSync(statePath(H), "utf-8");
    await hook("PreToolUse", "A", call("t1"));
    expect(readFileSync(statePath(H), "utf-8")).toBe(before);
  });
});

describe("the folder", () => {
  beforeEach(async () => {
    await hook("UserPromptSubmit", "A");
    await hook("PreToolUse", "A", call("t1"));
  });

  it("goes with the session", () => {
    deleteState(H);
    expect(existsSync(runningToolsDir(H))).toBe(false);
  });

  it("moves with its name", async () => {
    renameState(H, "live-next");
    expect((await readLiveTurn(readState("live-next")!))!.tools).toHaveLength(1);
    expect(existsSync(runningToolsDir(H))).toBe(false);
  });

  it("is cleaned when its session ended by itself, and only then", () => {
    cleanupOrphans();
    expect(files()).toHaveLength(1);
    unlinkSync(statePath(H));
    cleanupOrphans();
    expect(existsSync(runningToolsDir(H))).toBe(false);
  });

  it("can hold a file that goes away or is not finished during a read", async () => {
    writeFileSync(join(runningToolsDir(H), "A.t2.json.tmp"), "{");
    expect(await ids()).toEqual(["t1"]);
  });
});
