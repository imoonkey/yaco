/** `contextLeft` of `yaco agent status` and `list`: the number of the chat, or none. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { list, renderList, renderStatus, status } from "../../src/commands/agent/status.ts";
import { writeState, type SessionState } from "../../src/lib/core/agent/session-state.ts";
import { readContextLeft } from "../../src/lib/core/agent/providers/context-left.ts";
import { readChatPage } from "../../src/lib/core/agent/providers/transcript.ts";
import { encodeClaudeCwd } from "../../src/lib/core/project/encode.ts";

vi.mock("../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../src/lib/core/agent/tmux.ts")>()),
  checkSessionAlive: () => true,
  getAgentPid: () => 1,
  snapshotTmuxProbe: () => ({ alive: () => true, agentPid: () => 1, mayAsk: () => false }),
}));

const CWD = "/work/demo";
const ENV = { ...process.env };
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-context-left-"));
  Object.assign(process.env, { HOME: home, YACO_HOME: join(home, ".yaco") });
  mkdirSync(join(home, ".claude"));
  settings({ autoCompactWindow: 1_000_000 });
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(home, { recursive: true, force: true });
});

const settings = (value: object) => writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(value));
const answer = (used: number, extra: object = {}) =>
  ({ type: "assistant", message: { model: "claude-opus-5-6", content: [], usage: { input_tokens: used } }, ...extra });
const compact = { type: "system", subtype: "compact_boundary" };
const tokenCount = (used: number) =>
  ({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { total_tokens: used }, model_context_window: 258_400 } } });

function session(provider: "claude" | "codex", records: object[] | null, handle = provider): SessionState {
  const state: SessionState = {
    handle, provider, sessionPath: CWD, pid: 1, sessionId: `id-${handle}`, status: "idle", createdAt: "2026-12-20T00:00:00.000Z",
  };
  const dir = provider === "claude"
    ? join(home, ".claude", "projects", encodeClaudeCwd(CWD))
    : join(home, ".codex", "sessions", "2026", "12", "20");
  mkdirSync(dir, { recursive: true });
  const name = provider === "claude" ? `${state.sessionId}.jsonl` : `rollout-1-${state.sessionId}.jsonl`;
  if (records) writeFileSync(join(dir, name), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  writeState(state);
  return state;
}

it.each([
  ["claude: the last answer", "claude", [answer(100_000), answer(410_000), { type: "user", message: { content: "x" } }], 59],
  ["claude: not the answer of a subagent", "claude", [answer(410_000), answer(10_000, { isSidechain: true })], 59],
  ["claude: behind a large tool result", "claude", [answer(410_000), { type: "noise", blob: "n".repeat(1024 * 1024) }], 59],
  ["claude: none after a compact", "claude", [answer(410_000), compact], undefined],
  ["claude: the first answer after a compact", "claude", [answer(410_000), compact, answer(30_000)], 97],
  ["claude: none before the first answer", "claude", [{ type: "user", message: { content: "x" } }], undefined],
  ["claude: none without a log", "claude", null, undefined],
  ["codex: as its TUI counts", "codex", [tokenCount(20_000), tokenCount(87_223)], 69],
  ["codex: none after a compact", "codex", [tokenCount(87_223), { type: "compacted" }], undefined],
] as const)("%s", async (_name, provider, records, left) => {
  const state = session(provider, records as object[] | null);
  expect(await readContextLeft(state)).toBe(left);
  const page = await readChatPage(state);
  expect(page.ok && (page.value.context.tokens?.left ?? undefined)).toBe(left);
});

it("is none without a window of the user", async () => {
  settings({});
  expect(await readContextLeft(session("claude", [answer(410_000)]))).toBeUndefined();
});

it("is none when the log cannot be read", async () => {
  mkdirSync(join(home, ".claude", "projects", encodeClaudeCwd(CWD), "id-claude.jsonl"), { recursive: true });
  expect(await readContextLeft(session("claude", null))).toBeUndefined();
});

it("status and list have it, and a reconcile does not read the logs", async () => {
  session("claude", [answer(410_000)]);
  session("codex", null);
  const one = await status("claude");
  expect(one).toMatchObject({ handle: "claude", contextLeft: 59 });
  expect(renderStatus(one)).toMatch(/^contextLeft: +59%$/m);
  const rows = await list({ all: true });
  expect(rows.map((row) => row.contextLeft)).toEqual([59, undefined]);
  expect(rows[1]).not.toHaveProperty("contextLeft");
  expect(renderList(rows).split("\n").map((line) => line.trim().split(/ +/).slice(1))).toEqual([["idle", "demo", "59%", "left"], ["idle", "demo"]]);
  expect((await list({ all: true, reconcile: true }))[0]).not.toHaveProperty("contextLeft");
});
