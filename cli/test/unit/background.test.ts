/** The background work of a Claude session: hooks and log in, counts out. The payloads and
 *  the records have the form of Claude Code 2.1.357. */

import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyBackgroundEvent, logPosition, type BackgroundEvent } from "../../src/lib/core/agent/background-store.ts";
import { backgroundPath, readBackground } from "../../src/lib/core/agent/background.ts";
import { applyToolEvent } from "../../src/lib/core/agent/live-store.ts";
import type { HookEvent, SessionState } from "../../src/lib/core/agent/model.ts";
import { readFile } from "node:fs/promises";

let dir: string;
let log: string;
let previous: string | undefined;
let session: SessionState;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-background-"));
  previous = process.env.YACO_AGENT_SESSIONS_DIR;
  process.env.YACO_AGENT_SESSIONS_DIR = dir;
  log = join(dir, "log-1.jsonl");
  writeFileSync(log, "");
  session = { handle: "demo", provider: "claude", sessionPath: "/w", pid: 1, sessionId: "log-1", status: "idle", createdAt: "2026-12-24T00:00:00Z" };
});
afterEach(() => {
  if (previous === undefined) delete process.env.YACO_AGENT_SESSIONS_DIR;
  else process.env.YACO_AGENT_SESSIONS_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
});

const hook = (event: HookEvent, input: BackgroundEvent = {}, at = logPosition(log)): void => applyBackgroundEvent(session, event, input, at);
const start = (source = "startup"): void => hook("SessionStart", { source });
const tool = (tool_name: string, tool_response: object, agent_id?: string): void => hook("PostToolUse", { tool_name, tool_response, agent_id });
const shell = (id: string, agent?: string): void => tool("Bash", { stdout: "", backgroundTaskId: id }, agent);
const agent = (id: string): void => tool("Agent", { isAsync: true, status: "async_launched", agentId: id });
const stop = (...tasks: [id: string, type: string][]): void => hook("Stop", { background_tasks: tasks.map(([id, type]) => ({ id, type, status: "running" })) });
const write = (record: object): void => appendFileSync(log, `${JSON.stringify(record)}\n`);
const noise = (bytes: number): void => write({ type: "noise", blob: "n".repeat(bytes) });
const enqueue = (id: string, rest: string, extra: object = {}): void =>
  write({ type: "queue-operation", operation: "enqueue", content: `<task-notification>\n<task-id>${id}</task-id>\n${rest}\n</task-notification>`, ...extra });
const end = (id: string, status = "completed"): void => enqueue(id, `<status>${status}</status>\n<summary>It ended</summary>`);
const count = () => readBackground(session, "log-1", statSync(log).size, async (from) => (await readFile(log)).subarray(from));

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
    enqueue("m1", "<summary>Monitor event</summary>\n<event>the build is at <status>pending</status></event>");
    expect(await count()).toEqual({ monitor: 1 });
    enqueue("m1", "<event>[Monitor expired after 6s with no events delivered.]</event>");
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
    const atStop = logPosition(log);
    noise(10);
    shell("b3");
    hook("Stop", { background_tasks: [{ id: "b2", type: "shell" }, { id: "m1", type: "monitor" }, { id: "a1", type: "subagent" }, { id: "w1", type: "workflow" }, null] }, atStop);
    expect(await count()).toEqual({ shell: 2, monitor: 1, agent: 1 });
    stop();
    expect(await count()).toEqual({});
  });

  it("a shell that ends before its hook runs is seen", async () => {
    start();
    end("b1");
    shell("b1");
    expect(await count()).toEqual({});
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
    const next = { logId: "log-2", size: 0 };
    hook("SessionStart", { source: "clear" }, next);
    hook("PostToolUse", { tool_name: "Bash", tool_response: { backgroundTaskId: "b2" } }, next);
    const read = () => readBackground(session, "log-2", 0, async () => Buffer.alloc(0));
    expect(await read()).toBeNull();
    hook("Stop", { background_tasks: [{ id: "b1", type: "shell" }, { id: "b2", type: "shell" }] }, next);
    expect(await read()).toEqual({ shell: 2 });
  });

  it("reads one turn of the log, and is not known when that is too long", async () => {
    start();
    shell("b1");
    noise(3 * 1024 * 1024);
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
