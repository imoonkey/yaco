/** `userAt`: which events count as a message of the user. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markAgentMessage } from "../src/lib/core/agent/agent-message.ts";
import { runHookEventForSession, type HookInput } from "../src/lib/core/agent/hook-event.ts";
import type { SessionState } from "../src/lib/core/agent/model.ts";
import { readState, writeState } from "../src/lib/core/agent/session-state.ts";

const H = "user-at-test";
const BEFORE = "2026-06-01T00:00:00.000Z";
const ORIGINAL = process.env["YACO_AGENT_SESSIONS_DIR"];
let root: string;
let log: string;

const seed = (partial: Partial<SessionState> = {}) => writeState({
  handle: H, provider: "claude", sessionPath: "/tmp/whatever", pid: 0, sessionId: "s", status: "idle",
  createdAt: BEFORE, userAt: BEFORE, ...partial,
});
const hook = (event: string, input: HookInput) =>
  runHookEventForSession(readState(H)!, event, { prompt_id: "A", transcript_path: log, ...input });
const record = (promptSource: string, promptId = "A") =>
  `${JSON.stringify({ type: "user", promptId, promptSource, message: { content: "check the run" } })}\n`;
const isUser = () => readState(H)!.userAt !== BEFORE;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-user-at-"));
  process.env["YACO_AGENT_SESSIONS_DIR"] = root;
  log = join(root, "s.jsonl");
  writeFileSync(log, record("typed"));
  seed();
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
  else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIGINAL;
  rmSync(root, { recursive: true, force: true });
});

const agent = markAgentMessage({ from: "w-1", text: "done" });
it.each([
  ["text of the user", "go on", true],
  ["text of the user in Chinese", "继续", true],
  ["text of the user that quotes a message of an agent", `${agent}\nwhat is this?`, true],
  ["a message of another agent", agent, false],
  ["one with the words of Claude around it", `Another Claude session sent a message:\n${agent}\n\nThis came from another Claude session — not typed by your user.`, false],
  ["a message of another Claude session", 'Another Claude session sent a message:\n<cross-session-message from="uds:/s" from-name="w-1">\ndone\n</cross-session-message>', false],
  ["one that comes during a turn", '<cross-session-message from="uds:/s" from-name="w-1">\ndone\n</cross-session-message>', false],
  ["the end of a background task", "<task-notification>\n<task-id>b1</task-id>\n</task-notification>", false],
])("%s", async (_, prompt, expected) => {
  await hook("UserPromptSubmit", { prompt });
  expect(readState(H)!.status).toBe("processing");
  expect(isUser()).toBe(expected);
});

it("a timer is not the user, also when its record comes after the hook began", async () => {
  writeFileSync(log, "");
  const writer = hook("UserPromptSubmit", { prompt: "check the run" });
  appendFileSync(log, record("system"));
  await writer;
  expect(readState(H)).toMatchObject({ status: "processing", userAt: BEFORE });
});

it("a message of the user during the turn of a timer counts", async () => {
  writeFileSync(log, record("system"));
  await hook("UserPromptSubmit", { prompt: "check the run" });
  await hook("UserPromptSubmit", { prompt: "and tell me" });
  expect(isUser()).toBe(true);
});

it("the prompt of a schedule is not of the user, the next one is", async () => {
  seed({ spawnedBy: "schedule", userAt: undefined });
  await hook("UserPromptSubmit", { prompt: "check the run" });
  expect(readState(H)).toMatchObject({ status: "processing" });
  expect(readState(H)!.userAt).toBeUndefined();
  await hook("Stop", {});
  await hook("UserPromptSubmit", { prompt: "go on", prompt_id: "B" });
  expect(readState(H)!.userAt).toBeDefined();
});

it("a prompt without a record is of the user", async () => {
  writeFileSync(log, "");
  await hook("UserPromptSubmit", { prompt: "go on" });
  expect(isUser()).toBe(true);
});

it("a prompt of Codex needs no log", async () => {
  seed({ provider: "codex" });
  await hook("UserPromptSubmit", { prompt: "go on", prompt_id: undefined, turn_id: "t", transcript_path: "/none" });
  expect(isUser()).toBe(true);
});

it("a message of the user counts while a prompt of a subagent is open", async () => {
  await hook("UserPromptSubmit", { prompt: agent });
  await hook("PermissionRequest", { tool_name: "Bash", tool_use_id: "p", tool_input: { command: "ls" }, agent_id: "sub" });
  expect(readState(H)!.status).toBe("blocked");
  await hook("UserPromptSubmit", { prompt: "go on" });
  expect(readState(H)!.status).toBe("blocked");
  expect(isUser()).toBe(true);
});

it("a timer does not take back a newer message of the user", async () => {
  writeFileSync(log, "");
  const timer = hook("UserPromptSubmit", { prompt: "check the run" });
  const newer = "2099-01-01T00:00:00.000Z";
  // The state is written at the first await, and the search for the record waits.
  await new Promise((resolve) => setImmediate(resolve));
  writeState({ ...readState(H)!, userAt: newer });
  appendFileSync(log, record("system"));
  await timer;
  expect(readState(H)!.userAt).toBe(newer);
});

it("a message of the user in the pause of a Stop does not drop the Stop", async () => {
  await hook("UserPromptSubmit", { prompt: "go on" });
  const stop = hook("Stop", {});
  writeState({ ...readState(H)!, userAt: "2099-01-01T00:00:00.000Z" });
  await stop;
  expect(readState(H)!.status).toBe("idle");
});

it("a long closing message keeps its end", async () => {
  const text = `${"x".repeat(5000)} 要继续吗？`;
  writeFileSync(log, `${JSON.stringify({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text }] } })}\n`);
  await hook("Stop", {});
  const { notice } = readState(H)!;
  expect([...notice!]).toHaveLength(2000);
  expect(notice).toMatch(/^x+…x+ 要继续吗？$/);
});

it("the answer to a question counts, a prompt of a subagent does not", async () => {
  await hook("UserPromptSubmit", { prompt: "go on", agent_id: "sub" });
  expect(isUser()).toBe(false);
  await hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", tool_input: { questions: [{ question: "A or B?" }] } });
  expect(isUser()).toBe(false);
  await hook("PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q" });
  expect(isUser()).toBe(true);
});
