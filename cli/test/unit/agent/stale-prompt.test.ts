/** The stale check of a `blocked` session: it believes the screen, looks twice, and keeps
 *  a prompt that opens between its looks and its write. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileSession, resolveSession } from "../../../src/commands/agent/status.ts";
import { applyPromptEvent, readOpenPromptsSync } from "../../../src/lib/core/agent/prompt-store.ts";
import { readState, statePath, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const m = vi.hoisted(() => ({ screens: [] as string[], onSleep: () => {} }));
vi.mock("../../../src/lib/core/sleep.ts", () => ({ sleepSync: () => m.onSleep() }));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  captureScreen: () => (m.screens.length > 1 ? m.screens.shift()! : m.screens[0]!),
  capturePane: () => m.screens[0]!,
}));

const screen = (path: string) => readFileSync(new URL(`../../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
const BOX = screen("box/claude-busy-wide");
const DIALOG = screen("dialog/claude-perm-bash");
const probe = { alive: () => true, agentPid: () => 1, mayAsk: () => false };
const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/stale", pid: 1, sessionId: "s", status: "blocked",
  blockReason: "permission", createdAt: "2026-12-23T00:00:00.000Z",
};
const ENV = { ...process.env };
let dir: string;
const permission = (agentId: string, id: string) => {
  applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: "Bash", input: { command: id }, toolUseId: id, agentId });
  applyPromptEvent("worker", STATE.createdAt, { event: "PermissionRequest", tool: "Bash", input: { command: id }, agentId });
};
const open = () => readOpenPromptsSync("worker", STATE.createdAt).open.map((record) => record.toolUseId);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-stale-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  Object.assign(process.env, { YACO_HOME: dir, HOME: dir });
  m.onSleep = () => {};
  writeState(STATE);
  permission("a1", "one");
  const past = new Date(Date.now() - 20_000);
  utimesSync(statePath("worker"), past, past);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

it("an open input box in both looks removes the prompt and the block", async () => {
  m.screens = [BOX];
  await reconcileSession("worker", probe);
  expect(open()).toEqual([]);
  expect(readState("worker")?.status).not.toBe("blocked");
});

it.each([
  ["an open dialog", [DIALOG]],
  ["a dialog in the second look", [BOX, DIALOG]],
  ["a screen that is not clear", ["half a repaint"]],
])("%s keeps both", async (_, screens) => {
  m.screens = screens;
  await reconcileSession("worker", probe);
  expect(open()).toEqual(["one"]);
  expect(readState("worker")).toEqual(STATE);
});

it("a prompt that opens after the first look keeps both", async () => {
  m.screens = [BOX];
  m.onSleep = () => { m.onSleep = () => {}; permission("a2", "two"); };
  await reconcileSession("worker", probe);
  expect(open()).toEqual(["one", "two"]);
  expect(readState("worker")).toEqual(STATE);
});

it("a prompt that opens after the first look keeps the status for a reader that writes nothing", async () => {
  m.screens = [BOX];
  m.onSleep = () => permission("a2", "two");
  expect(await resolveSession("worker", probe)).toMatchObject({ status: "blocked" });
});

it("a closed record stays: its call can ask next", async () => {
  m.screens = [BOX];
  applyPromptEvent("worker", STATE.createdAt, { event: "PreToolUse", tool: "Bash", input: { command: "x" }, toolUseId: "x", agentId: "a3" });
  await reconcileSession("worker", probe);
  applyPromptEvent("worker", STATE.createdAt, { event: "PermissionRequest", tool: "Bash", input: { command: "x" }, agentId: "a3" });
  expect(open()).toEqual(["x"]);
});
