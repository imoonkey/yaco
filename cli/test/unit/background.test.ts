/** The background work of a session: hooks and log in, counts out. The payloads and the records
 *  have the form of Claude Code 2.1.357 and Codex 0.180.0. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyBackgroundEvent, backgroundMoment, withTerminals, type BackgroundEvent } from "../../src/lib/core/agent/background-store.ts";
import { backgroundPath, readBackground, readBackgroundWork } from "../../src/lib/core/agent/background.ts";
import { codexTerminals } from "../../src/lib/core/agent/providers/codex-terminals.ts";
import { applyToolEvent } from "../../src/lib/core/agent/live-store.ts";
import type { HookEvent, SessionState } from "../../src/lib/core/agent/model.ts";
import { readFile } from "node:fs/promises";

let dir: string;
let log: string;
let previous: string | undefined;
let session: SessionState;
/** The time of the last event, in ms. */
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-background-"));
  previous = process.env.YACO_AGENT_SESSIONS_DIR;
  process.env.YACO_AGENT_SESSIONS_DIR = dir;
  clock = Date.parse("2026-12-24T01:00:00Z");
  log = join(dir, "log-1.jsonl");
  writeFileSync(log, "");
  session = { handle: "demo", provider: "claude", sessionPath: "/w", pid: 1, sessionId: "log-1", status: "idle", createdAt: "2026-12-24T00:00:00Z" };
});
afterEach(() => {
  if (previous === undefined) delete process.env.YACO_AGENT_SESSIONS_DIR;
  else process.env.YACO_AGENT_SESSIONS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
});

/** Each event is a second after the one before it. */
const tick = (): number => (clock += 1000);
const moment = (path = log) => backgroundMoment(session, path, tick());
const hook = (event: HookEvent, input: BackgroundEvent = {}, at = moment()): void => applyBackgroundEvent(session, event, input, at);
const start = (source = "startup"): void => hook("SessionStart", { source });
const tool = (tool_name: string, tool_response: object, agent_id?: string): void => hook("PostToolUse", { tool_name, tool_response, agent_id });
const shell = (id: string, agent?: string): void => tool("Bash", { stdout: "", backgroundTaskId: id }, agent);
const agent = (id: string): void => tool("Agent", { isAsync: true, status: "async_launched", agentId: id });
const stop = (...tasks: [id: string, type: string][]): void => hook("Stop", { background_tasks: tasks.map(([id, type]) => ({ id, type, status: "running" })) });
const write = (record: object): void => appendFileSync(log, `${JSON.stringify(record)}\n`);
const noise = (bytes: number): void => write({ type: "noise", blob: "n".repeat(bytes) });
const enqueue = (id: string, rest: string, extra: object = {}): void =>
  write({ type: "queue-operation", operation: "enqueue", timestamp: new Date(tick()).toISOString(), content: `<task-notification>\n<task-id>${id}</task-id>\n${rest}\n</task-notification>`, ...extra });
const end = (id: string, status = "completed"): void => enqueue(id, `<status>${status}</status>\n<summary>It ended</summary>`);
const readLog = async (from: number) => (await readFile(log)).subarray(from);
const count = () => readBackground(session, "log-1", statSync(log).size, readLog);
const running = async () => (await readBackgroundWork(session, "log-1", statSync(log).size, readLog))?.running;

describe("background work", () => {
  it("counts each kind from its start to its end", async () => {
    start();
    expect(await count()).toEqual({});
    shell("b1");
    shell("b2");
    tool("Monitor", { taskId: "m1", timeoutMs: 1000, persistent: false });
    agent("a1");
    expect(await count()).toEqual({ shell: 2, monitor: 1, agent: 1 });
    end("b1");
    end("a1");
    expect(await count()).toEqual({ shell: 1, monitor: 1 });
    end("b2", "failed");
    end("m1", "killed");
    expect(await count()).toEqual({});
  });

  it("says what runs, in the words of the agent", async () => {
    const poll = { description: "Wait for the port", command: "sleep 9; echo x" };
    start();
    hook("PostToolUse", { tool_name: "Monitor", tool_input: { ...poll, timeout_ms: 1 }, tool_response: { taskId: "m1" } });
    hook("PostToolUse", { tool_name: "Agent", tool_input: { description: "Look at the docs", prompt: "long" }, tool_response: { isAsync: true, agentId: "a1" } });
    hook("PostToolUse", { tool_name: "SendMessage", tool_input: { message: "go on", description: "no" }, tool_response: { resumedAgentId: "a1" } });
    hook("PreToolUse", { tool_name: "Bash", agent_id: "a1" });
    expect(await running()).toEqual([{ kind: "monitor", ...poll }, { kind: "agent", description: "Look at the docs" }]);
    hook("Stop", { background_tasks: [{ id: "m1", type: "monitor", status: "running", ...poll }, { id: "b1", type: "shell", description: " ", command: "x".repeat(400) }] });
    expect(await running()).toEqual([{ kind: "monitor", ...poll }, { kind: "shell", command: `${"x".repeat(299)}…` }]);
  });

  it("other tools, and a command that ran in the foreground, start nothing", async () => {
    start();
    tool("Bash", { stdout: "x" });
    tool("TaskUpdate", { taskId: "3" });
    tool("Agent", { status: "completed", agentId: "a1" });
    expect(await count()).toEqual({});
  });

  it("a monitor that expires has ended, and one that reports has not", async () => {
    start();
    tool("Monitor", { taskId: "m1" });
    enqueue("m1", "<summary>Monitor event</summary>\n<event>tick</event>");
    enqueue("m1", "<summary>Monitor event</summary>\n<event>the build <status>completed</status></event>");
    expect(await count()).toEqual({ monitor: 1 });
    enqueue("m1", "<event>[Monitor expired after 6 builds] still running</event>");
    enqueue("m1", "<event>[Monitor expired after 6s of silence] still running</event>");
    expect(await count()).toEqual({ monitor: 1 });
    enqueue("m1", "<event>[Monitor expired after 6s with no events delivered. Re-arm it if you still need the watch.]</event>");
    expect(await count()).toEqual({});
  });

  it("only an enqueued notification is an end: not a prompt or an output with that text", async () => {
    start();
    shell("b1");
    const text = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>";
    write({ type: "queue-operation", operation: "remove", content: text });
    write({ type: "queue-operation", operation: "enqueue", content: `look at ${text}` });
    write({ type: "user", message: { content: `{"type":"queue-operation"} ${text}` } });
    expect(await count()).toEqual({ shell: 1 });
  });

  it("TaskStop ends a shell or a monitor, which the log does not tell", async () => {
    start();
    shell("b1");
    shell("b2");
    tool("TaskStop", { task_id: "b1", task_type: "local_bash" });
    expect(await count()).toEqual({ shell: 1 });
  });

  it("a Stop tells all that runs, and what began after it stays", async () => {
    start();
    shell("b1");
    noise(10);
    shell("b0");
    const atStop = moment();
    shell("b3");
    shell("b4");
    tool("TaskStop", { task_id: "b0", task_type: "local_bash" });
    hook("Stop", { background_tasks: [{ id: "b0", type: "shell" }, { id: "b2", type: "shell" }, { id: "m1", type: "monitor" }, { id: "a1", type: "subagent" }, { id: "w1", type: "workflow" }, null] }, atStop);
    expect(await count()).toEqual({ shell: 3, monitor: 1, agent: 1 });
    stop();
    expect(await count()).toEqual({});
  });

  it("a shell that ends before its hook runs is seen, also behind a large record", async () => {
    start();
    end("b1");
    noise(600_000);
    shell("b1");
    expect(await count()).toEqual({});
  });

  it("an end between a Stop and the start of its hook is seen", async () => {
    start();
    agent("a1");
    shell("b1");
    const stopAt = clock + 1000;
    const enqueueAt = (id: string) => { clock = stopAt + 50 - 1000; end(id); };
    const hookAt = stopAt + 700;
    enqueueAt("a1");
    enqueueAt("b1");
    hook("Stop", { background_tasks: [{ id: "a1", type: "subagent" }, { id: "b1", type: "shell" }] }, backgroundMoment(session, log, hookAt));
    expect(await count()).toEqual({});
  });

  it("forgets the oldest of more than 50 agents that ended", async () => {
    start();
    for (let n = 0; n < 52; n++) agent(`a${n}`);
    for (let n = 0; n < 51; n++) tool("TaskStop", { task_id: `a${n}`, task_type: "local_agent" });
    const { tasks } = JSON.parse(readFileSync(backgroundPath("demo"), "utf-8"));
    expect(tasks).toHaveLength(51);
    expect(tasks.map(({ id }: { id: string }) => id)).not.toContain("a0");
    expect(await count()).toEqual({ agent: 1 });
  });

  it.each(["{", "null", '{"createdAt":"2026-12-24T00:00:00Z","logId":"log-1","isComplete":true,"tasks":[null]}', '{"createdAt":"2026-12-24T00:00:00Z","logId":"log-1","isComplete":true,"tasks":[{"id":"b1","kind":"shell","since":{"size":-1,"time":1}}]}', '{"createdAt":"2026-12-24T00:00:00Z","logId":"log-1"}'])("a file with %s is not known, and the next Stop writes a new one", async (json) => {
    mkdirSync(join(dir, "running", "demo"), { recursive: true });
    writeFileSync(backgroundPath("demo"), json);
    expect(await count()).toBeNull();
    stop(["b1", "shell"]);
    expect(await count()).toEqual({ shell: 1 });
  });

  it("an agent that ended wakes by a message, or by the end of its own shell", async () => {
    start();
    agent("a1");
    shell("b1", "a1");
    end("a1");
    expect(await count()).toEqual({ shell: 1 });
    end("b1");
    hook("PreToolUse", { agent_id: "a1", tool_name: "Bash" });
    expect(await count()).toEqual({ agent: 1 });
    end("a1");
    stop();
    expect(await count()).toEqual({});
    hook("PreToolUse", { agent_id: "a1", tool_name: "Bash" });
    expect(await count()).toEqual({ agent: 1 });
    tool("TaskStop", { task_id: "a1", task_type: "local_agent" });
    expect(await count()).toEqual({});
    tool("SendMessage", { success: true, resumedAgentId: "a1" });
    expect(await count()).toEqual({ agent: 1 });
  });

  it("an agent that nobody launched is not counted: Claude runs some of its own", async () => {
    start();
    hook("PreToolUse", { agent_id: "a9", tool_name: "Bash" });
    expect(await count()).toEqual({});
  });

  it("is not known before a hook told it, for another process or for another log", async () => {
    expect(await count()).toBeNull();
    shell("b1");
    hook("SessionStart", { source: "compact" });
    expect(await count()).toBeNull();
    stop(["b1", "shell"]);
    expect(await count()).toEqual({ shell: 1 });
    session = { ...session, createdAt: "2026-12-24T09:00:00Z" };
    expect(await count()).toBeNull();
    start("resume");
    expect(await count()).toEqual({});
  });

  it("a compact keeps it; after a clear the next Stop tells it", async () => {
    start();
    shell("b1");
    hook("SessionStart", { source: "compact" });
    expect(await count()).toEqual({ shell: 1 });
    shell("b0");
    agent("a1");
    end("a1");
    const next = join(dir, "log-2.jsonl");
    hook("SessionStart", { source: "clear" }, moment(next));
    hook("PostToolUse", { tool_name: "Bash", tool_response: { backgroundTaskId: "b2" } }, moment(next));
    const read = () => readBackground(session, "log-2", 0, async () => Buffer.alloc(0));
    expect(await read()).toBeNull();
    const atStop = moment(next);
    hook("PostToolUse", { tool_name: "TaskStop", tool_response: { task_id: "b0" }, agent_id: "a1" }, moment(next));
    hook("PostToolUse", { tool_name: "Bash", tool_response: { backgroundTaskId: "b3" } }, moment(next));
    hook("Stop", { background_tasks: [{ id: "b0", type: "shell" }, { id: "b1", type: "shell" }, { id: "b2", type: "shell" }] }, atStop);
    expect(await read()).toEqual({ shell: 3 });
    hook("PreToolUse", { agent_id: "a1", tool_name: "Bash" }, moment(next));
    expect(await read()).toEqual({ shell: 3, agent: 1 });
  });

  it("an event of another log changes nothing, and nothing is known of that log", async () => {
    start();
    shell("b1");
    const other = join(dir, "log-2.jsonl");
    hook("PostToolUse", { tool_name: "Bash", tool_response: { backgroundTaskId: "b2" } }, moment(other));
    expect(await count()).toEqual({ shell: 1 });
    expect(await readBackground(session, "log-2", 0, async () => Buffer.alloc(0))).toBeNull();
  });

  it("reads one turn of the log, and is not known when that is too long", async () => {
    start();
    shell("b1");
    noise(5 * 1024 * 1024);
    expect(await count()).toEqual({ shell: 1 });
    noise(1024 * 1024);
    expect(await count()).toBeNull();
    stop(["b1", "shell"]);
    expect(await count()).toEqual({ shell: 1 });
  });

  it("stays over the next prompt, which deletes the running tools", async () => {
    start();
    shell("b1");
    applyToolEvent("demo", "UserPromptSubmit", "turn-2", {});
    expect(existsSync(backgroundPath("demo"))).toBe(true);
    expect(await count()).toEqual({ shell: 1 });
  });
});

describe("background work of Codex", () => {
  const run = (id: string, extra: object = {}) => {
    hook("PreToolUse", { tool_name: "Bash", tool_use_id: id, ...extra });
    applyToolEvent("demo", "PreToolUse", session.turn!.id, { tool_name: "Bash", tool_use_id: id, tool_input: { command: "x" } });
  };
  const logEnd = (id: string) => write({ type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", id, status: "completed" } } });
  const turn = (id: string) => {
    session = { ...session, status: "processing", turn: { id, startedAt: "2026-12-24T01:00:00Z" } };
    hook("UserPromptSubmit");
    applyToolEvent("demo", "UserPromptSubmit", id, {});
  };
  const endTurn = () => {
    hook("Stop");
    applyToolEvent("demo", "Stop", session.turn!.id, {});
    session = { ...session, status: "idle", turn: undefined };
  };
  beforeEach(() => {
    session = { ...session, provider: "codex" };
    turn("t1");
  });

  it("counts a command that outlives its turn, until the log has its end", async () => {
    run("e1");
    run("e2");
    expect(await count()).toEqual({});
    hook("PostToolUse", { tool_name: "Bash", tool_use_id: "e2" });
    endTurn();
    expect(await count()).toEqual({ shell: 1 });
    write({ type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "m", text: '"type":"CommandExecution","id":"e1"' } } });
    expect(await count()).toEqual({ shell: 1 });
    logEnd("e1");
    expect(await count()).toEqual({});
  });

  it("a Stop of the user has no hook: its command is counted at once, and over the next prompts", async () => {
    run("e1");
    expect(await count()).toEqual({});
    write({ type: "event_msg", payload: { type: "turn_aborted", root_turn_id: "t1", turn_id: "t1", reason: "interrupted" } });
    expect(await count()).toEqual({ shell: 1 });
    turn("t2");
    noise(3 * 1024 * 1024);
    turn("t3");
    noise(3 * 1024 * 1024);
    expect(await count()).toEqual({ shell: 1 });
    logEnd("e1");
    endTurn();
    expect(await count()).toEqual({});
    expect(JSON.parse(readFileSync(backgroundPath("demo"), "utf-8")).tasks).toEqual([]);
  });

  it("the list says the commands that run, and nothing when the terminal says that none runs", async () => {
    run("e1", { tool_input: { command: "npm run dev" } });
    run("refused", { tool_input: { command: "sleep 9" } });
    expect(await running()).toEqual([]);
    hook("Stop", {}, { ...moment(), terminals: 1 });
    session = { ...session, status: "idle", turn: undefined };
    const [dev, sleep] = ["npm run dev", "sleep 9"].map((command) => ({ kind: "shell", command }));
    expect(await count()).toEqual({ shell: 1 });
    expect(await running()).toEqual([dev, sleep]);
    logEnd("e1");
    expect(await count()).toEqual({});
    expect(await running()).toEqual([]);
  });

  it.each([
    [0, {}, {}, 1],
    [1, { shell: 1 }, {}, 1],
    [null, { shell: 2 }, { shell: 1 }, 2],
  ])("a refused call has no end: the terminal says that %s run", async (terminals, atStop, atEnd, withNext) => {
    run("e1");
    run("refused");
    hook("Stop", {}, { ...moment(), terminals });
    applyToolEvent("demo", "Stop", "t1", {});
    session = { ...session, status: "idle", turn: undefined };
    expect(await count()).toEqual(atStop);
    logEnd("e1");
    expect(await count()).toEqual(atEnd);
    turn("t2");
    run("e2");
    endTurn();
    expect(await count()).toEqual({ shell: withNext });
  });

  it("a command that ends during the look at the terminal is not taken for a refused one", async () => {
    run("server");
    run("short");
    const before = moment();
    logEnd("short");
    hook("Stop", {}, withTerminals(before, 1));
    session = { ...session, status: "idle", turn: undefined };
    expect(await count()).toEqual({ shell: 1 });
  });

  it("a wrong look at the terminal is right again at the next Stop", async () => {
    run("server");
    hook("Stop", {}, { ...moment(), terminals: 0 });
    session = { ...session, status: "idle", turn: undefined };
    expect(await count()).toEqual({});
    hook("UserPromptSubmit");
    hook("Stop", {}, { ...moment(), terminals: 1 });
    expect(await count()).toEqual({ shell: 1 });
  });

  const box = "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n\n  GPT-6 · /r";
  it.each([
    ["  1 background terminal running · /ps to view · /stop to close", 1],
    ["• Working (5s • esc to interrupt) · 12 background terminals running · /ps to view", 12],
    ["  1 background terminal running · /p", 1],
    ["• Working (5s • esc to interrupt)", 0],
    ["• Working (5s • esc to interrupt) · Running hooks", 0],
    ["• Working (5s • esc to interrupt) · 1 backgr", null],
    ["• Working (5s • esc to inter", null],
    ["  2 backg", null],
    ["• 3 background terminals are fine", 0],
    ["  1 background terminal running · /ps to view\n\n  2 background terminals running · /ps to view", 2],
    ["• Working (5s • esc to interrupt) · 1 background terminal running\n\n• Queued\n  a\n  b\n  c\n  d", 1],
    ["", 0],
  ])("reads the line of Codex: %j", (line, terminals) => {
    expect(codexTerminals(`• ok\n\n${line}\n\n${box}`)).toBe(terminals);
  });

  it.each(["  Run this?\n› 1. Yes\n  2. No", "/ T R A N S C R I P T /\n› start the server\n  ok"])("knows nothing from a screen without the open box: %j", (screen) => {
    expect(codexTerminals(screen)).toBeNull();
  });

  it("not the command of a subagent, another tool, another log or another process", async () => {
    run("e1", { agent_id: "a1" });
    hook("PreToolUse", { tool_name: "apply_patch", tool_use_id: "e2" });
    run("e3");
    endTurn();
    expect(await count()).toEqual({ shell: 1 });
    hook("PreToolUse", { tool_name: "Bash", tool_use_id: "e4" }, moment(join(dir, "log-2.jsonl")));
    expect(await count()).toBeNull();
    session = { ...session, createdAt: "2026-12-24T09:00:00Z" };
    hook("UserPromptSubmit");
    expect(await count()).toEqual({});
  });
});
