import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState } from "../../../src/lib/core/agent/model.ts";
import { hasOpenQuestion } from "../../../src/lib/core/agent/providers/last-turn.ts";

const HOME = process.env["HOME"];
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-open-question-"));
  process.env["HOME"] = home;
});
afterEach(() => {
  process.env["HOME"] = HOME;
  rmSync(home, { recursive: true, force: true });
});

const text = (value: string) => [{ type: "Text", text: value }];
const ask = { type: "AgentMessage", id: "call_1", content: text("Which?"), phase: "final_answer", delivery: "async", questions: [{ title: "Which?", options: ["A"] }] };
const done = { type: "AgentMessage", id: "m", content: text("done"), phase: "final_answer" };
const user = (value: string) => ({ type: "UserMessage", content: [{ type: "text", text: value }] });
const reply = user('<send_user_message_question_reply>\n[{"answer":"A","question":"Which?","questionItemId":"[\\"request_user_input_async\\",\\"call_1\\",0]"}]\n</send_user_message_question_reply>');

const isOpen = (items: object[]) => {
  const dir = join(home, ".codex", "sessions", "2026", "12", "25");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rollout-1-id-1.jsonl"), items.map((item) => `${JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item } })}\n`).join(""));
  return hasOpenQuestion({ handle: "w", provider: "codex", sessionId: "id-1", sessionPath: "/w" } as SessionState);
};

it("a question of Codex stays open after the turn, until an answer or a new prompt", async () => {
  expect(await isOpen([user("go"), ask, done])).toBe(true);
  expect(await isOpen([user("go"), ask, reply, done])).toBe(false);
  expect(await isOpen([user("go"), ask, done, user("leave it"), done])).toBe(false);
  expect(await isOpen([user("go"), done])).toBe(false);
});

it("finds a question before 9 MB of later work, and says when there was none", async () => {
  const work = Array.from({ length: 9 }, () => ({ ...done, phase: "commentary", content: text("x".repeat(1024 * 1024)) }));
  expect(await isOpen([user("go"), ask, ...work, done])).toBe(true);
  expect(await isOpen([user("go"), ...work, done])).toBe(false);
});

it("is open when the session has no log: nobody knows", async () => {
  expect(await hasOpenQuestion({ handle: "w", provider: "codex", sessionId: "id-2", sessionPath: "/w" } as SessionState)).toBe(true);
});
