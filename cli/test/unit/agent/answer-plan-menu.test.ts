/** The plan of Codex: the Stop hook opens its record, and `yaco agent answer` takes a row of the menu. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer } from "../../../src/commands/agent/answer.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { reconcileSession } from "../../../src/commands/agent/status.ts";
import { runHookEventForSession, type HookInput } from "../../../src/lib/core/agent/hook-event.ts";
import { readOpenPromptsSync, readResultsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { viewPrompt } from "../../../src/lib/core/agent/prompt-view.ts";
import { readState, statePath, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { FakePlanMenu } from "../../helpers/fake-plan-menu.ts";

const m = vi.hoisted(() => ({ slept: 0, screen: (): string => "", press: (_key: string): unknown => null }));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + m.slept;
  return { sleepSync: (ms: number) => { m.slept += ms; } };
});
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: () => true,
  captureScreen: () => m.screen(),
  capturePane: () => m.screen(),
  sendRawKeys: (_: string, key: string) => m.press(key),
}));

const STATE: SessionState = {
  handle: "worker", provider: "codex", sessionPath: "/tmp/plan", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-25T00:00:00.000Z", turn: { id: "turn-1", startedAt: "2026-12-25T00:00:01.000Z" },
};
const PLAN = "1. Create `hello.txt`.\n";
const ENV = { ...process.env };
let dir: string;
let tui: FakePlanMenu;
const planOfTurn = (turn: string, text = PLAN) => JSON.stringify({ type: "event_msg", payload: { type: "item_completed", turn_id: turn, item: { type: "Plan", id: "i", text } } });
const fire = (event: string, extra: HookInput = {}) => runHookEventForSession(readState("worker")!, event, {
  session_id: "s", turn_id: "turn-1", transcript_path: join(dir, "rollout.jsonl"), cwd: "/tmp", ...extra,
});
const prompts = () => readOpenPromptsSync("worker", STATE.createdAt);
const id = () => prompts().open[0]!.id;
const view = () => viewPrompt(prompts(), readResultsSync("worker"), m.screen(), "codex");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-plan-menu-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  process.env["HOME"] = dir;
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key]; // The tests can run in the terminal of an agent.
  m.slept = 0;
  tui = new FakePlanMenu(PLAN);
  m.screen = () => tui.screen();
  m.press = (key) => tui.press(key);
  writeFileSync(join(dir, "rollout.jsonl"), `${planOfTurn("turn-1")}\n`);
  writeState(STATE);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

it("a turn that ends with a plan waits for the user", async () => {
  await fire("Stop");
  expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: "permission", notice: "Plan: 1. Create `hello.txt`.", pastTurns: ["turn-1"] });
  expect(view()).toEqual({ id: id(), permission: { kind: "plan", plan: PLAN }, cwd: "/tmp", answerable: true });
});

it("the plan of an older turn is over", async () => {
  writeFileSync(join(dir, "rollout.jsonl"), `${planOfTurn("turn-0")}\n`);
  await fire("Stop");
  expect(readState("worker")!.status).toBe("idle");
  expect(prompts().open).toEqual([]);
});

it.each([0, 1, 2])("Implement takes the first row, from row %i", async (cursor) => {
  tui.cursor = cursor;
  await fire("Stop");
  await answer("worker", { id: id(), decision: "allow" });
  expect(tui).toMatchObject({ keys: ["1"], taken: "implement" });
  expect(readState("worker")!.status).toBe("processing");
  expect(prompts().open).toEqual([]);
});

it("the prompt that Codex sends for the first row proves the answer", async () => {
  await fire("Stop");
  const request = { id: id(), decision: "allow" as const };
  const press = m.press;
  let hook: Promise<void> | null = null;
  m.press = (key) => { press(key); hook = fire("UserPromptSubmit", { turn_id: "turn-2", prompt: "Implement the plan." }); };
  await answer("worker", request);
  await hook;
  expect(readResultsSync("worker")).toEqual([{ ...request, state: "confirmed" }]);
  expect(readState("worker")).toMatchObject({ status: "processing", turn: { id: "turn-2" } });
});

it("Stay in Plan mode is Escape, and the session is idle", async () => {
  await fire("Stop");
  await answer("worker", { id: id(), decision: "deny" });
  expect(tui).toMatchObject({ keys: ["Escape"], taken: "stay" });
  expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "interrupted" });
});

it("a menu takes no text and no other row, and nothing is lost in silence", async () => {
  await fire("Stop");
  await expect(answer("worker", { id: id(), decision: "deny", text: "use Postgres" })).rejects.toThrow("only a plan of Claude");
  await expect(answer("worker", { id: id(), decision: "allow", row: "Yes, clear context and implement" })).rejects.toThrow("only a plan of Claude");
  expect(tui.keys).toEqual([]);
});

it("a turn that goes on, or the next one, ends the request", async () => {
  await fire("Stop");
  await fire("PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "c1" });
  expect(readState("worker")!.status).toBe("processing");
  expect(prompts().open).toEqual([]);
  await fire("Stop");
  await fire("UserPromptSubmit", { turn_id: "turn-2", prompt: "Change it" });
  expect(prompts().open).toEqual([]);
  expect(readState("worker")!.status).toBe("processing");
});

it("a second Stop of the turn, which a hook of the user made go on, brings the newer plan", async () => {
  await fire("Stop");
  const [old, before] = [id(), readState("worker")];
  await fire("Stop");
  expect([id(), readState("worker")]).toEqual([old, before]);
  appendFileSync(join(dir, "rollout.jsonl"), `${planOfTurn("turn-1", "Another plan")}\n`);
  await fire("Stop");
  expect(id()).not.toBe(old);
  expect(view()).toMatchObject({ permission: { plan: "Another plan" }, answerable: true });
  expect(readState("worker")).toMatchObject({ status: "blocked", notice: "Plan: Another plan" });
  await expect(answer("worker", { id: old, decision: "allow" })).rejects.toEqual(expect.objectContaining({ code: "CONFLICT" }));
  expect(tui.keys).toEqual([]);
});

it("a plain message does not go to the menu: its Enter would start the work", async () => {
  await fire("Stop");
  await expect(sendExclusive("worker", "change the plan")).rejects.toThrow("implements its plan");
  expect(tui.keys).toEqual([]);
});

const reconcileLater = async () => {
  const old = new Date(Date.now() - 60_000);
  utimesSync(statePath("worker"), old, old);
  await reconcileSession("worker", { alive: () => true, agentPid: () => 1, mayAsk: () => false });
};
const LIMIT = { type: "task_complete", error: { message: "Usage limit", codex_error_info: "usage_limit_exceeded" } };
/** What reconcile reads: the log in the folder of Codex. */
const logTurn = (...payloads: object[]) => {
  const day = join(dir, ".codex", "sessions", "2026", "12", "25");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, "rollout-2026-12-25T00-00-00-s.jsonl"), payloads.map((payload) => `${JSON.stringify({ type: "event_msg", payload })}\n`).join(""));
};

it("a turn that goes on keeps its plan until its next Stop, also when a reconcile comes between", async () => {
  await fire("Stop");
  const old = id();
  tui.press("Escape");
  logTurn({ type: "task_started", turn_id: "turn-1" });
  await reconcileLater();
  expect(id()).toBe(old);
  appendFileSync(join(dir, "rollout.jsonl"), `${planOfTurn("turn-1", "Another plan")}\n`);
  await fire("Stop");
  expect(readState("worker")).toMatchObject({ status: "blocked", notice: "Plan: Another plan" });
});

it("a usage limit after the plan stays one", async () => {
  await fire("Stop");
  tui.press("Escape");
  logTurn({ type: "task_started", turn_id: "turn-1" }, LIMIT);
  await reconcileLater();
  expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "limit" });
});

it("a menu that somebody closed in the terminal ends without a second notification", async () => {
  await fire("Stop");
  tui.press("Escape");
  await reconcileLater();
  expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "interrupted" });
  expect(prompts().open).toEqual([]);
});

it("a `/compact` after a menu that somebody closed works, and its end is no news", async () => {
  await fire("Stop");
  await fire("PreCompact", { turn_id: undefined, trigger: "manual" });
  expect(readState("worker")!.status).toBe("processing");
  expect(prompts().open).toEqual([]);
  await fire("PostCompact", { turn_id: undefined, trigger: "manual" });
  expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "interrupted" });
});

it("an automatic compaction leaves the plan open", async () => {
  await fire("Stop");
  const before = readState("worker");
  await fire("PreCompact", { trigger: "auto" });
  expect(prompts().open).toHaveLength(1);
  expect(readState("worker")).toEqual(before);
});

it("no key when the terminal does not show the menu", async () => {
  await fire("Stop");
  const plan = id();
  tui.press("Escape");
  expect(view()).toMatchObject({ id: plan, answerable: false });
  await expect(answer("worker", { id: plan, decision: "allow" })).rejects.toEqual(expect.objectContaining({ code: "CONFLICT" }));
  expect(tui.keys).toEqual(["Escape"]);
});
