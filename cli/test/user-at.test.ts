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

it("the answer to a question counts, a prompt of a subagent does not", async () => {
  await hook("UserPromptSubmit", { prompt: "go on", agent_id: "sub" });
  expect(isUser()).toBe(false);
  await hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", tool_input: { questions: [{ question: "A or B?" }] } });
  expect(isUser()).toBe(false);
  await hook("PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q" });
  expect(isUser()).toBe(true);
});
