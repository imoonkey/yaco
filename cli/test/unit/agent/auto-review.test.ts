/** Codex asks a second model before the user, but its hook of the request comes in both cases. */

import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { readOpenPromptsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { readState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const STATE: SessionState = {
  handle: "worker", provider: "codex", sessionPath: "/tmp/x", pid: 0, sessionId: "s",
  status: "processing", createdAt: "2026-12-25T00:00:00.000Z", turn: { id: "turn-2", startedAt: "2026-12-25T00:00:01.000Z" },
};
const ENV = { ...process.env };
let dir: string;
const context = (turn_id: string, approvals_reviewer: string, approval_policy = "on-request") =>
  JSON.stringify({ type: "turn_context", payload: { turn_id, approval_policy, approvals_reviewer } });
const quote = JSON.stringify({ type: "response_item", payload: { text: context("turn-2", "auto_review") } });

const askWith = async (tool_name: string, ...log: string[]) => {
  writeFileSync(join(dir, "rollout.jsonl"), log.map((line) => `${line}\n`).join(""));
  await runHookEventForSession(readState("worker")!, "PermissionRequest", {
    session_id: "s", turn_id: "turn-2", transcript_path: join(dir, "rollout.jsonl"), cwd: "/tmp", tool_name, tool_input: { command: "touch a" },
  });
  return { status: readState("worker")!.status, open: readOpenPromptsSync("worker", STATE.createdAt).open.length };
};
const ask = (...log: string[]) => askWith("Bash", ...log);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-auto-review-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  process.env["YACO_HOME"] = dir;
  process.env["HOME"] = dir;
  writeState(STATE);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

it("a request that Codex reviews itself does not call the user", async () => {
  expect(await ask(context("turn-1", "user"), context("turn-2", "auto_review"), "{half")).toEqual({ status: "processing", open: 0 });
});

it.each([
  ["the user reviews", [context("turn-1", "auto_review"), context("turn-2", "user")]],
  ["the reviewer is not known", [context("turn-1", "auto_review")]],
  ["the policy is another one", [context("turn-2", "auto_review", "untrusted")]],
  ["a text only quotes the setting", [context("turn-2", "user"), quote]],
])("the user is called when %s", async (_, log) => {
  expect(await ask(...log)).toEqual({ status: "blocked", open: 1 });
});

it("the user is called for a tool of an MCP server, which can have its own reviewer", async () => {
  expect(await askWith("mcp__mail__send", context("turn-2", "auto_review"))).toEqual({ status: "blocked", open: 1 });
});
