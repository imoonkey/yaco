/** `yaco agent wait <name> --idle`: when it returns, and with what. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForIdle } from "../../../src/commands/agent/wait-idle.ts";
import { parseWaitArgs } from "../../../src/commands/agent/wait.ts";
import { backgroundPath } from "../../../src/lib/core/agent/background.ts";
import type { CliError } from "../../../src/lib/core/errors.ts";
import { applyPromptEvent } from "../../../src/lib/core/agent/prompt-store.ts";
import { turnStateFromTranscript } from "../../../src/lib/core/agent/providers/output.ts";
import { deleteSession, readState, renameState, statePath, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { encodeClaudeCwd } from "../../../src/lib/core/project/encode.ts";

const m = vi.hoisted(() => ({ screen: "" }));
vi.mock("../../../src/lib/core/sleep.ts", () => ({ sleepSync: () => {} }));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  captureScreen: () => m.screen,
}));

const CWD = "/work/demo";
const T0 = Date.parse("2026-12-24T10:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const ENV = { ...process.env };
let home: string;

const prompt = (text = "do it") => ({ type: "user", message: { content: text } });
const final = (text: string) => ({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text }] } });
const step = { type: "assistant", message: { stop_reason: "tool_use", content: [{ type: "text", text: "a step" }] } };
const codexText = (type: string, text: string, extra: object = {}) =>
  ({ type: "event_msg", payload: { type: "item_completed", item: { type, id: "m", content: [{ type: "Text", text }], ...extra } } });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-wait-idle-"));
  Object.assign(process.env, { HOME: home, YACO_HOME: join(home, ".yaco") });
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  process.env = { ...ENV };
  rmSync(home, { recursive: true, force: true });
});

/** In `status` since `seconds`. */
function put(status: SessionState["status"], seconds: number, extra: Partial<SessionState> = {}): void {
  writeState({
    handle: "w", provider: "claude", sessionPath: CWD, pid: 1, sessionId: "id-1", status,
    createdAt: at(-3600), statusEnteredAt: at(seconds), ...extra,
  });
}

function log(records: object[], provider = "claude"): void {
  const dir = provider === "claude"
    ? join(home, ".claude", "projects", encodeClaudeCwd(CWD))
    : join(home, ".codex", "sessions", "2026", "12", "24");
  mkdirSync(dir, { recursive: true });
  const name = provider === "claude" ? "id-1.jsonl" : "rollout-1-id-1.jsonl";
  writeFileSync(join(dir, name), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

/** Wait on a clock that only a sleep moves. `events` run when their second has come. */
async function wait(events: Record<number, () => void> = {}, timeoutMs = 60_000, resolve = async (handle: string): Promise<SessionState | null> => readState(handle)) {
  const left = Object.entries(events).map(([second, run]) => ({ time: T0 + Number(second) * 1000, run }));
  const result = await waitForIdle("w", {
    timeoutMs,
    resolve,
    sleep: async (ms) => {
      vi.setSystemTime(Date.now() + ms);
      while (left[0] && left[0].time <= Date.now()) left.shift()!.run();
    },
  }).catch((error: CliError) => ({ code: error.code, message: error.message, reason: (error.details as { reason?: string })?.reason }));
  return { ...result, seconds: (Date.now() - T0) / 1000 };
}

describe("an idle session", () => {
  it("returns at once with the last answer", async () => {
    put("idle", -60);
    log([prompt(), final("one"), prompt(), step, final("two")]);
    expect(await wait()).toEqual({ handle: "w", provider: "claude", outcome: "final", text: "two", seconds: 0 });
  });

  it("codex too", async () => {
    put("idle", -60, { provider: "codex" });
    log([codexText("UserMessage", "do it"), codexText("AgentMessage", "done", { phase: "final_answer" }), { type: "event_msg", payload: { type: "task_complete" } }], "codex");
    expect(await wait()).toMatchObject({ outcome: "final", text: "done", seconds: 0 });
  });

  it.each([
    ["an interrupt", [prompt(), final("old"), prompt(), step, prompt("[Request interrupted by user]")]],
    ["an interrupt of a turn that a task started", [prompt(), final("old"), step, prompt("[Request interrupted by user]")]],
    ["a command of the shell, which the agent sees", [final("old"), prompt("<bash-input>ls</bash-input>"), prompt("<bash-stdout>a</bash-stdout>")]],
    ["an error in a turn that a task started", [prompt(), final("old"), prompt("<task-notification><summary>done</summary></task-notification>"), step]],
    ["a prompt that names a tag", [final("old"), prompt('explain "<command-name>" please')]],
    ["an error", [prompt(), final("old"), prompt()]],
    ["a skill that gave no answer", [final("old"), prompt("<command-message>qa</command-message>\n<command-name>/qa</command-name>")]],
    ["no prompt yet", []],
  ])("has no answer after %s, and not the one before", async (_name, records) => {
    put("idle", -60);
    log(records);
    expect(await wait()).toMatchObject({ outcome: "none", text: "", seconds: 0 });
  });

  it.each([
    ["a compact", { type: "system", subtype: "compact_boundary" }],
    ["the stop of a background task", prompt("<task-notification>\n<task-id>b</task-id>\n<status>killed</status>\n<summary>stopped</summary>\n</task-notification>")],
  ])("keeps its answer after %s", async (_name, record) => {
    put("idle", -60);
    log([prompt(), final("one"), record]);
    expect(await wait()).toMatchObject({ outcome: "final", text: "one" });
  });

  it("fails when the usage limit stopped it", async () => {
    put("idle", -60, { idleReason: "limit", notice: "resets 4pm" });
    log([prompt(), final("old"), prompt()]);
    expect(await wait()).toMatchObject({ code: "RATE_LIMIT", message: expect.stringContaining("resets 4pm"), reason: "TURN_FAILED" });
  });

  it("keeps its answer after a command of the TUI", async () => {
    put("idle", -60);
    log([prompt(), final("one"), prompt("<command-name>/compact</command-name>"), prompt("<local-command-stdout>Compacted</local-command-stdout>")]);
    expect(await wait()).toMatchObject({ outcome: "final", text: "one" });
  });
});

it("waits for the end of the turn", async () => {
  put("processing", -60);
  log([prompt()]);
  const result = await wait({ 20: () => { log([prompt(), final("done")]); put("idle", 20); } });
  expect(result).toMatchObject({ outcome: "final", text: "done" });
  expect(result.seconds).toBeGreaterThanOrEqual(22);
  expect(result.seconds).toBeLessThan(24);
});

it("goes on over the moment between two turns", async () => {
  put("processing", -60);
  const result = await wait({
    5: () => { log([prompt(), final("first")]); put("idle", 5); },
    6: () => put("processing", 6),
    20: () => { log([prompt(), final("first"), prompt(), final("second")]); put("idle", 20); },
  });
  expect(result).toMatchObject({ outcome: "final", text: "second" });
});

it("counts from the last end, also when a turn between two looks was not seen", async () => {
  put("processing", -60);
  log([prompt(), final("done")]);
  expect((await wait({ 5: () => put("idle", 5), 6: () => put("idle", 6) })).seconds).toBeGreaterThanOrEqual(8);
});

it("goes on over the idle moment of a new session before its prompt", async () => {
  put("starting", -1);
  const result = await wait({
    2: () => put("idle", 2),
    8: () => put("processing", 8),
    20: () => { log([prompt(), final("done")]); put("idle", 20); },
  });
  expect(result).toMatchObject({ outcome: "final", text: "done" });
});

it("goes on over the idle moment of a resumed session, whose log has an old answer", async () => {
  put("idle", 0, { createdAt: at(-1) });
  const old = [prompt(), { ...final("old"), timestamp: at(-3600) }];
  log(old);
  const result = await wait({
    5: () => put("processing", 5, { createdAt: at(-1) }),
    20: () => { log([...old, prompt(), { ...final("new"), timestamp: at(20) }]); put("idle", 20, { createdAt: at(-1) }); },
  });
  expect(result).toMatchObject({ outcome: "final", text: "new" });
});

it("looks behind a stale state: an interrupt has no hook", async () => {
  put("processing", -60);
  utimesSync(statePath("w"), (T0 - 20_000) / 1000, (T0 - 20_000) / 1000);
  log([prompt(), prompt("[Request interrupted by user]")]);
  expect(await wait({}, 60_000, async (handle) => ({ ...readState(handle)!, status: "idle" }))).toMatchObject({ outcome: "none" });
});

it("goes on over the moment between a `/compact` and a prompt that waits, though the idle is an old one", async () => {
  log([prompt(), final("old")]);
  put("processing", 0);
  const result = await wait({
    5: () => put("idle", -600),
    6: () => put("processing", 6),
    20: () => { log([prompt(), final("old"), prompt(), final("new")]); put("idle", 20); },
  });
  expect(result).toMatchObject({ outcome: "final", text: "new" });
});

it("a compact is over when its command is in the log", async () => {
  put("processing", -60);
  log([
    prompt(), final("one"), { type: "system", subtype: "compact_boundary" }, { ...prompt("a summary"), isCompactSummary: true },
    prompt("<command-name>/compact</command-name>"), prompt("<local-command-stdout>Compacted</local-command-stdout>"),
  ]);
  expect(await turnStateFromTranscript(readState("w")!)).toEqual({ status: "idle" });
});

describe("a session that waits for its user", () => {
  it("refuses at an unknown startup screen, with its text", async () => {
    m.screen = "Choose a theme";
    put("blocked", -60, { blockReason: undefined });
    expect(await wait()).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Choose a theme") });
  });

  it("gives the question, with its options", async () => {
    put("blocked", -60, { blockReason: "question", notice: "Which?" });
    applyPromptEvent("w", at(-3600), {
      event: "PreToolUse", tool: "AskUserQuestion", toolUseId: "t",
      input: { questions: [{ header: "H", question: "Which?", options: [{ label: "A" }, { label: "B" }] }] },
    });
    expect(await wait()).toMatchObject({ outcome: "question", text: "🤔 Agent asks: Which?\n\n1) A\n2) B", seconds: 0 });
  });

  it("refuses for a permission, and says what it is", async () => {
    put("blocked", -60, { blockReason: "permission", notice: "Bash: git push" });
    expect(await wait()).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Bash: git push"), seconds: 0 });
  });

  it("refuses for a trust review", async () => {
    put("blocked", -60, { blockReason: "trust" });
    expect(await wait()).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("trust review") });
  });

  it("goes on over a permission that is answered in a moment", async () => {
    put("blocked", 0, { blockReason: "permission" });
    log([prompt(), final("done")]);
    expect(await wait({ 1: () => put("processing", 1), 5: () => put("idle", 5) })).toMatchObject({ outcome: "final" });
  });
});

describe("background work", () => {
  const background = (kind: "shell" | "agent") => {
    mkdirSync(join(backgroundPath("w"), ".."), { recursive: true });
    writeFileSync(backgroundPath("w"), JSON.stringify({
      createdAt: at(-3600), logId: "id-1", isComplete: true, tasks: [{ id: "b", kind, since: { size: 0, time: T0 - 1000 } }],
    }));
  };
  const ended = { type: "queue-operation", operation: "enqueue", timestamp: at(9), content: "<task-notification><task-id>b</task-id><status>completed</status></task-notification>" };

  it("a shell does not hold the wait, and the result names it", async () => {
    put("idle", -60);
    log([prompt(), final("started")]);
    background("shell");
    expect(await wait()).toMatchObject({ outcome: "final", text: "started", background: { shell: 1 }, seconds: 0 });
  });

  it("a subagent does: its end starts a turn", async () => {
    put("idle", -60);
    log([prompt(), final("started")]);
    background("agent");
    const result = await wait({
      10: () => { log([prompt(), final("started"), ended]); put("processing", 10); },
      20: () => { log([prompt(), final("started"), ended, final("all done")]); put("idle", 20); },
    });
    expect(result).toMatchObject({ outcome: "final", text: "all done" });
    expect(result).not.toHaveProperty("background");
  });
});

describe("the end", () => {
  it("of the session", async () => {
    put("processing", -60);
    expect(await wait({ 5: () => deleteSession(readState("w")!) })).toMatchObject({ code: "NOT_FOUND", reason: "ENDED" });
  });
  it("in a crash", async () => {
    put("processing", -60);
    expect(await wait({ 5: () => put("crashed", 5, { exitCode: 137 }) })).toMatchObject({ code: "NOT_FOUND", reason: "CRASHED", message: expect.stringContaining("137") });
  });
  it("of the time", async () => {
    put("processing", -60);
    expect(await wait({}, 3000)).toMatchObject({ code: "TIMEOUT", seconds: 3 });
  });
  it("is not a rename", async () => {
    put("processing", -60);
    log([prompt(), final("done")]);
    const result = await wait({ 5: () => renameState("w", "moved"), 10: () => writeState({ ...readState("moved")!, status: "idle", statusEnteredAt: at(10) }) });
    expect(result).toMatchObject({ handle: "w", outcome: "final", text: "done" });
  });
});

it("parses --idle, and no other origin with it", () => {
  expect(parseWaitArgs(["w", "--idle", "--timeout-ms", "5"])).toEqual({ handle: "w", origin: { kind: "idle" }, timeoutMs: 5 });
  expect(() => parseWaitArgs(["w", "--idle", "--from-start"])).toThrow(/mutually exclusive/);
  expect(() => parseWaitArgs(["w"])).toThrow(/--idle/);
});
