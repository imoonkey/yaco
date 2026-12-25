/** `yaco agent answer` for a plan of Claude, against a terminal that takes keys. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, parseAnswerRequest } from "../../../src/commands/agent/answer.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { readOpenPromptsSync, readResultsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { viewPrompt } from "../../../src/lib/core/agent/prompt-view.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { FakePermission } from "../../helpers/fake-permission.ts";
import { FakePlan } from "../../helpers/fake-plan.ts";

const m = vi.hoisted(() => ({ slept: 0, screen: (): string => "", press: (_key: string) => {}, paste: (_text: string) => {} }));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + m.slept;
  return { sleepSync: (ms: number) => { m.slept += ms; } };
});
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: () => true,
  captureScreen: () => m.screen(),
  sendRawKeys: (_: string, key: string) => m.press(key),
  pasteText: (_: string, [text]: string[], before: () => void) => { before(); m.paste(text!); },
}));

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/plan", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-25T00:00:00.000Z",
};
const PLAN = "# Add a file\n\n1. Create `hello.txt`.\n";

const ENV = { ...process.env };
let dir: string;
let tui: FakePlan;
const fire = (event: string) => runHookEventForSession(readState("worker")!, event, {
  tool_name: "ExitPlanMode", tool_input: tui.call.input, cwd: "/tmp", ...(event === "PermissionRequest" ? {} : { tool_use_id: "call-1" }),
});
const prompts = () => readOpenPromptsSync("worker", STATE.createdAt);
const id = () => prompts().open[0]!.id;
const view = () => viewPrompt(prompts(), readResultsSync("worker"), m.screen(), "claude");
const CONFLICT = expect.objectContaining({ code: "CONFLICT" });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "yaco-plan-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key]; // The tests can run in the terminal of an agent.
  m.slept = 0;
  tui = new FakePlan(PLAN);
  m.screen = () => tui.screen();
  m.press = (key) => tui.press(key);
  m.paste = (text) => tui.paste(text);
  writeState(STATE);
  await fire("PreToolUse");
  await fire("PermissionRequest");
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

it.each([0, 1])("approves with the row that asks for each edit, from row %i", async (cursor) => {
  tui.cursor = cursor;
  expect(view()).toEqual({ id: id(), permission: { kind: "plan", plan: PLAN, path: tui.path }, otherApproval: { row: tui.otherRow, label: "Use auto mode" }, cwd: "/tmp", answerable: true });
  await answer("worker", { id: id(), decision: "allow" });
  expect(tui).toMatchObject({ keys: ["2"], taken: "row 2" });
  expect(readState("worker")!.status).toBe("processing");
});

it("the user can take the other row, by its words", async () => {
  const request = { id: id(), decision: "allow" as const, row: tui.otherRow };
  await answer("worker", request);
  expect(tui).toMatchObject({ keys: ["1"], taken: "row 1" });
  expect(readFileSync(join(dir, "answers.jsonl"), "utf-8")).toContain(`"decision":"allow","row":"${tui.otherRow}"`);
  expect(await answer("worker", request)).toBe(false);
  await expect(answer("worker", { id: request.id, decision: "allow" })).rejects.toEqual(CONFLICT);
});

it("takes no other row when the terminal shows other words", async () => {
  await expect(answer("worker", { id: id(), decision: "allow", row: "Yes, auto-accept edits" })).rejects.toEqual(CONFLICT);
  tui.otherRow = "Yes, and use a new mode";
  expect(view()).not.toHaveProperty("otherApproval");
  await expect(answer("worker", { id: id(), decision: "allow", row: tui.otherRow })).rejects.toEqual(CONFLICT);
  expect(tui.keys).toEqual([]);
});

it("no agent can take the other row, also not the parent", async () => {
  const parent = { ...STATE, handle: "boss", sessionId: "boss-1" };
  writeState(parent);
  writeState({ ...readState("worker")!, parentSession: "boss", parentCreatedAt: parent.createdAt });
  process.env["CLAUDE_CODE_SESSION_ID"] = "boss-1";
  await expect(answer("worker", { id: id(), decision: "allow", row: tui.otherRow })).rejects.toThrow("only the user");
  expect(tui.keys).toEqual([]);
  await answer("worker", { id: id(), decision: "allow" });
  expect(tui.taken).toBe("row 2");
});

it("refuses without a text by Escape, which ends the turn", async () => {
  await answer("worker", { id: id(), decision: "deny" });
  expect(readState("worker")!.userAt).toBeUndefined();
  expect(tui).toMatchObject({ keys: ["Escape"], taken: "denied" });
  expect(readState("worker")).toMatchObject({ status: "idle", idleReason: "interrupted" });
});

it("a refusal with a text of the user is a message of the user", async () => {
  await answer("worker", { id: id(), decision: "deny", text: "use Postgres" });
  expect(readState("worker")!.userAt).toBeDefined();
});

it("a refusal with a text that nothing proves can have arrived, so it counts", async () => {
  const [press, screen] = [m.press, m.screen];
  let shown: string | null = null;
  m.press = (key) => { if (key === "Enter") shown = tui.screen(); press(key); };
  m.screen = () => shown ?? screen();
  await expect(answer("worker", { id: id(), decision: "deny", text: "use Postgres" })).rejects.toMatchObject({ code: "INTERNAL" });
  expect(readState("worker")!.userAt).toBeDefined();
});

it("a refusal with a text of the parent is no message of the user", async () => {
  const parent = { ...STATE, handle: "boss", sessionId: "boss-1" };
  writeState(parent);
  writeState({ ...readState("worker")!, parentSession: "boss", parentCreatedAt: parent.createdAt });
  process.env["CLAUDE_CODE_SESSION_ID"] = "boss-1";
  await answer("worker", { id: id(), decision: "deny", text: "use Postgres" });
  expect(readState("worker")!.userAt).toBeUndefined();
});

it("refuses with a text, line by line, and the turn goes on", async () => {
  const request = { id: id(), decision: "deny" as const, text: "use Postgres\n2 files" };
  await answer("worker", request);
  expect(tui).toMatchObject({ keys: ["Down", "Down", "use Postgres", "\n2 files", "Enter"], taken: "refused: use Postgres\n2 files" });
  expect(readState("worker")!.status).toBe("processing");
  expect(prompts().open).toEqual([]);
  expect(await answer("worker", request)).toBe(false);
  await expect(answer("worker", { ...request, text: "other" })).rejects.toEqual(CONFLICT);
  expect(readFileSync(join(dir, "answers.jsonl"), "utf-8")).not.toContain("Postgres");
});

it.each(["allow", "deny"] as const)("%s sends no key when somebody is at the row for a text", async (decision) => {
  tui.cursor = 2;
  expect(view()).toMatchObject({ answerable: false, reason: expect.stringContaining("Somebody began") });
  await expect(answer("worker", { id: id(), decision })).rejects.toEqual(CONFLICT);
  tui.text = "my words";
  await expect(answer("worker", { id: id(), decision, ...(decision === "deny" && { text: "other" }) })).rejects.toEqual(CONFLICT);
  expect(tui.keys).toEqual([]);
});

const askOfSubagent = async () => {
  const dialog = new FakePermission("claude", { kind: "command", command: "make", description: "Build" }, { agentType: "Explore" });
  const { tool, input } = dialog.call;
  for (const event of ["PreToolUse", "PermissionRequest"]) {
    await runHookEventForSession(readState("worker")!, event, {
      tool_name: tool, tool_input: input, cwd: "/tmp", agent_id: "sub-1", agent_type: "Explore", ...(event === "PreToolUse" && { tool_use_id: "call-2" }),
    });
  }
  return dialog;
};

it("sends no key while a subagent waits too: its dialog can be next", async () => {
  const plan = id();
  await askOfSubagent();
  expect(view()).toMatchObject({ id: plan, answerable: false, reason: expect.stringContaining("not certain") });
  await expect(answer("worker", { id: plan, decision: "allow" })).rejects.toEqual(CONFLICT);
  expect(tui.keys).toEqual([]);
});

it("a plan that opens behind another request proves the decision on that one", async () => {
  const plan = id();
  const dialog = await askOfSubagent();
  m.screen = () => (dialog.open ? dialog : tui).screen();
  m.press = (key) => (dialog.open ? dialog : tui).press(key);
  await answer("worker", { id: prompts().open.find((record) => record.id !== plan)!.id, decision: "deny" });
  expect(dialog.taken).toBe("denied");
  expect(view()).toMatchObject({ id: plan, answerable: true });
});

it("stops when somebody types between its keys", async () => {
  m.paste = (text) => tui.paste(`${text} and mine`);
  await expect(answer("worker", { id: id(), decision: "deny", text: "one" })).rejects.toEqual(expect.objectContaining({ details: { partial: true } }));
  expect(tui.taken).toBeNull();
  expect(view().answerable).toBe(false);
});

it("only a refusal takes a text", () => {
  expect(() => parseAnswerRequest(JSON.stringify({ id: "p", decision: "allow", text: "x" }))).toThrow("only a refusal");
  expect(() => parseAnswerRequest(JSON.stringify({ id: "p", decision: "deny", row: "x" }))).toThrow("a row is for allow");
  expect(() => parseAnswerRequest(JSON.stringify({ id: "p", decision: "deny", text: "Tell Claude what to change" }))).toThrow("empty field");
  expect(parseAnswerRequest(JSON.stringify({ id: "p", decision: "deny", text: " a \n\n b\n" }))).toEqual({ id: "p", decision: "deny", text: "a\n b" });
});
