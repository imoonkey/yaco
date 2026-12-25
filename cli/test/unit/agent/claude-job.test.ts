/** The files are those of Claude Code 2.1.358. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSendWaitOrigin, waitForAgentCompletion, type WaitOrigin } from "../../../src/commands/agent/output.ts";
import { reconcileSession, resolveSession } from "../../../src/commands/agent/status.ts";
import { askFile, readAsks, type Ask } from "../../../src/lib/core/agent/asks.ts";
import { runHookEvent } from "../../../src/lib/core/agent/hook-event.ts";
import { encodeCursorToken } from "../../../src/lib/core/agent/providers/output.ts";
import { readMessageRows } from "../../../src/lib/core/agent/providers/message-read.ts";
import { readSessionSummaries } from "../../../src/lib/core/agent/providers/summary-read.ts";
import { readChatPage } from "../../../src/lib/core/agent/providers/transcript.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { encodeClaudeCwd } from "../../../src/lib/core/project/encode.ts";

vi.mock("../../../src/lib/core/sleep.ts", () => ({ sleepSync: () => {} }));
/** The id in the state file when its questions begin to move. */
const idAtMove = vi.hoisted((): (string | undefined)[] => []);
vi.mock("../../../src/lib/core/agent/follow-asks.ts", async (original) => {
  const { followAsks } = await original<typeof import("../../../src/lib/core/agent/follow-asks.ts")>();
  return { followAsks: (state: SessionState) => (idAtMove.push(readState(state.handle)?.sessionId), followAsks(state)) };
});

const OLD = "53d6cb1f-0000-4000-8000-000000000001";
const JOB = "a7d56152-0000-4000-8000-000000000002";
const CLEARED = "6c6ec90b-0000-4000-8000-000000000003";
/** No process has it, and none is an ancestor of this one. */
const PID = 0x7ffffff0;
const PATH = "/tmp/yaco-claude-job";
const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: PATH, pid: PID, sessionId: OLD, status: "idle",
  createdAt: "2026-12-24T00:00:00.000Z",
};
const probe = { alive: () => true, agentPid: () => PID, mayAsk: () => false };

const ENV = { ...process.env };
let home: string;
const logOf = (id: string) => join(home, ".claude", "projects", encodeClaudeCwd(PATH), `${id}.jsonl`);
const writeJson = (path: string, value: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
};
const answer = (text: string, timestamp: string) =>
  JSON.stringify({ type: "assistant", timestamp, message: { stop_reason: "end_turn", content: [{ type: "text", text }] } });
const writeLog = (id: string, ...lines: string[]) => {
  mkdirSync(join(logOf(id), ".."), { recursive: true });
  writeFileSync(logOf(id), lines.map((line) => `${line}\n`).join(""));
};
function park(current: string, pid = PID): void {
  writeJson(join(home, ".claude", "sessions", `${pid}.json`), { pid, sessionId: OLD, kind: "interactive", parkedJobId: "a7d56152" });
  writeJson(join(home, ".claude", "jobs", "a7d56152", "state.json"), { sessionId: JOB, resumeSessionId: current, createdAt: "2026-12-24T02:00:00.000Z" });
}
const hook = (event: string, session_id: string, input = {}) =>
  runHookEvent(event, { session_id, transcript_path: logOf(session_id), ...input });

const ASK: Ask = { sessionId: OLD, id: "merge-12", at: "2026-12-24T01:30:00.000Z", question: "Merge?", options: [{ label: "Merge now" }], otherwise: "It stays open" };
const fileAsk = () => writeJson(askFile(OLD, ASK.id), ASK);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-claude-job-"));
  for (const key of ["TMUX", "TMUX_PANE", "YACO_AGENT_SESSIONS_DIR"]) delete process.env[key];
  Object.assign(process.env, { HOME: home, YACO_HOME: join(home, ".yaco"), YACO_AGENT_HANDLE: "worker" });
  writeState(STATE);
  writeState({ ...STATE, handle: "other", pid: PID - 1, sessionId: "own-other" });
  writeLog(OLD, answer("old", "2026-12-24T01:00:00.000Z"));
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(home, { recursive: true, force: true });
});

describe("a hook of the job", () => {
  it("moves the session to the new id, with its status", async () => {
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on", prompt_id: "t1" });
    expect(readState("worker")).toMatchObject({ sessionId: JOB, status: "processing" });
    await hook("PermissionRequest", JOB, { tool_name: "Bash", tool_input: { command: "ls" } });
    expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: "permission" });
    expect(readState("other")?.sessionId).toBe("own-other");
  });

  it("takes the children of the session along", async () => {
    writeState({ ...STATE, handle: "child", sessionId: "c", pid: PID - 2, parentSession: "worker", parentCreatedAt: "earlier", parentSessionId: OLD });
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    expect(readState("child")).toMatchObject({ parentCreatedAt: STATE.createdAt, parentSessionId: JOB });
  });

  it("takes the open questions along, and a /clear in the job does not", async () => {
    fileAsk();
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    expect(await readAsks()).toEqual([{ ...ASK, sessionId: JOB }]);
    await hook("Stop", JOB);
    park(CLEARED);
    await hook("SessionStart", CLEARED, { source: "clear" });
    expect(await readAsks()).toEqual([{ ...ASK, sessionId: JOB }]);
  });

  it("keeps who started the session for the history of the new id", async () => {
    writeState({ ...STATE, spawnedBy: "user:web" });
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    expect(JSON.parse(readFileSync(join(home, ".yaco", "agent", "origins", `${JOB}.json`), "utf-8"))).toMatchObject({ spawnedBy: "user:web", firstHandle: "worker" });
  });

  it("moves it in the middle of a turn too", async () => {
    park(JOB);
    await hook("PreToolUse", JOB, { tool_name: "Bash", prompt_id: "t1" });
    expect(readState("worker")).toMatchObject({ sessionId: JOB, status: "processing" });
  });

  it("does not move it before there is a log to show", async () => {
    park(JOB);
    await hook("SessionStart", JOB, { source: "fork" });
    expect(readState("worker")?.sessionId).toBe(OLD);
  });

  it("moves it on with each /clear in the job", async () => {
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    await hook("Stop", JOB);
    park(CLEARED);
    await hook("SessionStart", CLEARED, { source: "clear" });
    expect(readState("worker")).toMatchObject({ sessionId: CLEARED, status: "idle" });
  });

  it.each(["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop"])("%s of an agent that runs in the job changes nothing", async (event) => {
    park(JOB);
    process.env["CLAUDE_JOB_DIR"] = join(home, ".claude", "jobs", "a7d56152");
    const before = readState("worker");
    await hook(event, "adf8d69b-0000-4000-8000-000000000009", { prompt: "nested" });
    expect(readState("worker")).toEqual(before);
  });

  it("of another job changes nothing", async () => {
    park(JOB, PID - 7);
    const before = readState("worker");
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    expect(readState("worker")).toEqual(before);
  });

  it.each([["no job state", null], ["a bad id", { resumeSessionId: "../../x", createdAt: "2026-12-24T02:00:00.000Z" }]])("with %s changes nothing", async (_name, job) => {
    park(JOB);
    const path = join(home, ".claude", "jobs", "a7d56152", "state.json");
    if (job) writeJson(path, job);
    else rmSync(path);
    await hook("UserPromptSubmit", job?.resumeSessionId ?? JOB, { prompt: "go on" });
    expect(readState("worker")?.sessionId).toBe(OLD);
  });
});

it.each(["a hook", "a reconcile"])("%s moves the questions before the id, so a move that a crash stopped is done again", async (by) => {
  idAtMove.length = 0;
  fileAsk();
  writeJson(askFile(JOB, "moved-before"), { ...ASK, sessionId: JOB, id: "moved-before" });
  park(JOB);
  writeLog(JOB, answer("new", "2026-12-24T03:00:00.000Z"));
  await (by === "a hook" ? hook("UserPromptSubmit", JOB, { prompt: "go on" }) : reconcileSession("worker", probe));
  expect(idAtMove).toEqual([OLD]);
  expect(readState("worker")?.sessionId).toBe(JOB);
  expect((await readAsks()).map(({ id, sessionId }) => [id, sessionId]).sort()).toEqual([["merge-12", JOB], ["moved-before", JOB]]);
});

describe("the chat", () => {
  const texts = async () => {
    const page = await readChatPage(readState("worker")!);
    if (!page.ok) throw new Error(page.message);
    return page.value.items.map((item) => ("text" in item ? item.text : item.kind));
  };

  it("shows the old log until the new one is there", async () => {
    park(JOB);
    await hook("UserPromptSubmit", JOB, { prompt: "go on" });
    expect(await texts()).toEqual(["old"]);
    writeLog(JOB, answer("new", "2026-12-24T03:00:00.000Z"));
    expect(await texts()).toEqual(["new"]);
  });

  it("is empty after a /clear in the job", async () => {
    park(CLEARED);
    writeState({ ...STATE, sessionId: CLEARED });
    expect(await texts()).toEqual([]);
  });
});

it("the messages come from the old log until the new one is there", async () => {
  const texts = async () => {
    const rows = await readMessageRows({ ...STATE, sessionId: JOB });
    return rows.ok ? rows.value.map(({ text }) => text) : rows.message;
  };
  park(JOB);
  expect(await texts()).toEqual(["old"]);
  writeLog(JOB, answer("new", "2026-12-24T03:00:00.000Z"));
  expect(await texts()).toEqual(["new"]);
});

describe("the summary", () => {
  const prompt = (text: string) => JSON.stringify({ type: "user", message: { content: text } });
  const label = async (sessionId: string) => {
    const read = await readSessionSummaries([{ ...STATE, sessionId }]);
    return read.ok ? read.value[0]?.label : read;
  };

  it("comes from the old log until the new one is there", async () => {
    writeLog(OLD, prompt("Fix the build"));
    park(JOB);
    expect(await label(JOB)).toBe("Fix the build");
    writeLog(JOB, prompt("Now the docs"));
    expect(await label(JOB)).toBe("Now the docs");
  });

  it("is empty after a /clear in the job", async () => {
    writeLog(OLD, prompt("Fix the build"));
    park(CLEARED);
    expect(await label(CLEARED)).toBeUndefined();
  });
});

describe("reconcile", () => {
  it("moves a session whose hooks were lost, and a plain read only shows it", async () => {
    park(JOB);
    writeLog(JOB, answer("new", "2026-12-24T03:00:00.000Z"));
    expect((await resolveSession("worker", probe))?.sessionId).toBe(JOB);
    expect(readState("worker")?.sessionId).toBe(OLD);
    fileAsk();
    writeState({ ...STATE, handle: "child", sessionId: "c", pid: PID - 2, parentSession: "worker", parentSessionId: OLD });
    await reconcileSession("worker", probe);
    expect(readState("worker")?.sessionId).toBe(JOB);
    expect(await readAsks()).toEqual([{ ...ASK, sessionId: JOB }]);
    expect(readState("child")?.parentSessionId).toBe(JOB);
  });

  it("keeps the old id while the new log is missing", async () => {
    park(JOB);
    await reconcileSession("worker", probe);
    expect(readState("worker")?.sessionId).toBe(OLD);
  });
});

describe("a wait", () => {
  const LATER = new Date(Date.now() + 60_000).toISOString();
  const OLD_ANSWER = answer("old", "2026-12-24T01:00:00.000Z");
  /** From before the last compaction: it is not copied. */
  beforeEach(() => writeLog(OLD, answer("x".repeat(1000), "2026-12-24T00:30:00.000Z"), OLD_ANSWER));
  /** The old log is touched long after the move. */
  const move = () => {
    park(JOB);
    writeLog(JOB, OLD_ANSWER, answer("new", LATER));
    writeState({ ...STATE, sessionId: JOB });
  };
  const wait = (origin: WaitOrigin, onPoll: (n: number) => void = () => {}) => {
    let polls = 0;
    return waitForAgentCompletion("worker", origin, { isAlive: () => true, timeoutMs: 200, pollMs: 1, sleep: async () => onPoll(++polls) });
  };

  it("goes over to the new log, and takes no answer that was copied to it", async () => {
    const { after: _, ...origin } = await resolveSendWaitOrigin("worker") as Extract<WaitOrigin, { kind: "cursor" }>;
    expect(await wait(origin, (n) => { if (n === 2) move(); })).toMatchObject({ outcome: "final", text: "new" });
  });

  it("of a send does the same when the prompt of that send moved the session", async () => {
    const origin = await resolveSendWaitOrigin("worker");
    move();
    expect(await wait(origin)).toMatchObject({ outcome: "final", text: "new" });
  });

  it("goes over without a hook, and waits for an answer that comes later", async () => {
    const origin = await resolveSendWaitOrigin("worker");
    move();
    writeState(STATE);
    writeLog(JOB, OLD_ANSWER);
    expect(await wait(origin, (n) => { if (n === 5) move(); })).toMatchObject({ text: "new" });
  });

  it("is not ended by one read of a job file that Claude writes", async () => {
    const origin = await resolveSendWaitOrigin("worker");
    park(JOB);
    writeState({ ...STATE, sessionId: JOB });
    const job = join(home, ".claude", "jobs", "a7d56152", "state.json");
    expect(await wait(origin, (n) => { if (n === 1) writeFileSync(job, "{"); if (n === 2) park(JOB); if (n === 5) move(); })).toMatchObject({ text: "new" });
  });

  it("that begins before the new log is there takes no answer that was copied to it", async () => {
    park(JOB);
    writeState({ ...STATE, sessionId: JOB });
    const origin = await resolveSendWaitOrigin("worker");
    expect(await wait(origin, (n) => { if (n === 2) writeLog(JOB, OLD_ANSWER); if (n === 5) writeLog(JOB, OLD_ANSWER, answer("new", LATER)); })).toMatchObject({ text: "new" });
  });

  it("whose cursor is inside the copied records takes none of them", async () => {
    park(JOB);
    writeState({ ...STATE, sessionId: JOB });
    writeLog(JOB);
    const origin = await resolveSendWaitOrigin("worker");
    expect(origin).toMatchObject({ kind: "cursor", offset: 0 });
    expect(await wait(origin, (n) => { if (n === 2) writeLog(JOB, OLD_ANSWER); if (n === 5) writeLog(JOB, OLD_ANSWER, answer("new", LATER)); })).toMatchObject({ text: "new" });
  });

  it("from the start of the log keeps its time over a move", async () => {
    const after = Date.parse(LATER) + 1;
    expect(await wait({ kind: "from-start", after }, (n) => {
      if (n === 2) move(); // Its answer is from after the move and before the wait.
      if (n === 5) appendFileSync(logOf(JOB), `${answer("newest", new Date(after + 1).toISOString())}\n`);
    })).toMatchObject({ text: "newest" });
  });

  it("is not satisfied by what another thread still logs", async () => {
    const origin = await resolveSendWaitOrigin("worker");
    appendFileSync(logOf(OLD), `${answer("of the old thread", "2026-12-24T02:30:00.000Z").replace("end_turn", "tool_use")}\n`);
    writeState({ ...STATE, sessionId: CLEARED });
    await expect(wait(origin)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("goes over with the state still at the old id", async () => {
    const origin = await resolveSendWaitOrigin("worker");
    move();
    writeState(STATE);
    expect(await wait(origin)).toMatchObject({ text: "new" });
  });

  it.each(["in the pane", "in the job"])("takes no answer of another conversation that the user opened %s", async (where) => {
    const open = () => {
      writeLog(CLEARED, answer("of another one", "2026-12-24T03:00:00.000Z"));
      if (where === "in the job") park(CLEARED);
      writeState({ ...STATE, sessionId: CLEARED });
    };
    const origin = await resolveSendWaitOrigin("worker");
    await expect(wait(origin, (n) => { if (n === 2) open(); })).rejects.toMatchObject({ code: "CONFLICT" });
    // The message is in the log: its answer can still come.
    appendFileSync(logOf(OLD), '{"type":"user","message":{"content":"task"}}\n');
    writeState(STATE);
    expect(await wait(origin, (n) => { if (n === 2) open(); if (n === 4) appendFileSync(logOf(OLD), `${answer("own", LATER)}\n`); }))
      .toMatchObject({ text: "own" });
  });

  it("that began in another conversation of the job does not go to the one that was moved", async () => {
    park(CLEARED);
    writeLog(CLEARED, answer("cleared", "2026-12-24T03:30:00.000Z"));
    writeState({ ...STATE, sessionId: CLEARED });
    const origin = await resolveSendWaitOrigin("worker");
    appendFileSync(logOf(CLEARED), '{"type":"user","message":{"content":"task"}}\n');
    move();
    await expect(wait(origin)).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("of a user refuses the cursor of the old log", async () => {
    const token = encodeCursorToken({ provider: "claude", sessionId: OLD, path: logOf(OLD) });
    move();
    await expect(wait({ kind: "cursor", token, offset: 0 })).rejects.toMatchObject({ code: "INVALID" });
  });
});
