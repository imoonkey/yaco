/** `yaco agent list --children`: one look at the sessions that an agent leads. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { handleAgent } from "../../../src/commands/agent/index.ts";
import { list, renderChildren } from "../../../src/commands/agent/status.ts";
import { backgroundPath } from "../../../src/lib/core/agent/background.ts";
import { writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";
import { encodeClaudeCwd } from "../../../src/lib/core/project/encode.ts";

vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  snapshotTmuxProbe: () => ({ alive: () => true, agentPid: () => 1, mayAsk: () => false }),
}));

const CWD = "/work/demo";
const T0 = Date.parse("2026-12-25T10:00:00.000Z");
const LEAD_START = "2026-12-25T01:00:00.000Z";
const ago = (minutes: number) => new Date(T0 - minutes * 60_000).toISOString();
const ENV = { ...process.env };
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "yaco-children-"));
  Object.assign(process.env, { HOME: home, YACO_HOME: join(home, ".yaco") });
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  put("lead", { createdAt: LEAD_START, sessionId: "id-lead" });
});
afterEach(() => {
  vi.useRealTimers();
  process.env = { ...ENV };
  rmSync(home, { recursive: true, force: true });
});

function put(handle: string, extra: Partial<SessionState> = {}): void {
  writeState({
    handle, provider: "claude", sessionPath: CWD, pid: 1, sessionId: `id-${handle}`, status: "idle",
    createdAt: ago(300), statusEnteredAt: ago(43), ...extra,
  });
}
const child = (handle: string, extra: Partial<SessionState> = {}) =>
  put(handle, { parentSession: "lead", parentCreatedAt: LEAD_START, parentSessionId: "id-lead", spawnedBy: "agent", ...extra });

function shells(handle: string, count: number): void {
  const log = join(home, ".claude", "projects", encodeClaudeCwd(CWD), `id-${handle}.jsonl`);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, "");
  const path = backgroundPath(handle);
  mkdirSync(dirname(path), { recursive: true });
  const tasks = Array.from({ length: count }, (_, i) => ({ id: `b${i}`, kind: "shell", since: { size: 0, time: T0 } }));
  writeFileSync(path, JSON.stringify({ createdAt: ago(300), logId: `id-${handle}`, isComplete: true, tasks }));
}

const lines = async () => renderChildren(await list({ childrenOf: "lead" })).split("\n");

it("has the children of the lead from each folder, and no other session", async () => {
  child("w-a");
  child("w-b", { sessionPath: "/work/other" });
  child("w-old", { parentCreatedAt: "2026-12-20T00:00:00.000Z", parentSessionId: "id-older" });
  put("r-of-a", { parentSession: "w-a", parentCreatedAt: ago(300) });
  expect((await list({ childrenOf: "lead" })).map(({ name }) => name)).toEqual(["w-a", "w-b"]);
});

it("tells an idle child that waits for its own work from one where nothing runs", async () => {
  child("w-stopped");
  shells("w-stopped", 0);
  child("w-waits");
  shells("w-waits", 2);
  child("w-unknown");
  child("w-works", { status: "processing", statusEnteredAt: ago(5) });
  expect((await lines()).map((line) => line.replace(/ {2,}/g, " | "))).toEqual([
    "w-stopped | idle | 43m | nothing runs",
    "w-unknown | idle | 43m",
    "w-waits | idle | 43m | 2 shells",
    "w-works | processing | 5m",
  ]);
  expect((await list({ childrenOf: "lead" })).map(({ background }) => background)).toEqual([{}, undefined, { shell: 2 }, undefined]);
});

it("still lists a child whose log cannot be read, or whose provider this yaco does not know", async () => {
  child("w-a");
  mkdirSync(join(home, ".claude", "projects", encodeClaudeCwd(CWD), "id-w-a.jsonl"), { recursive: true });
  child("w-b", { provider: "other" as SessionState["provider"] });
  expect((await list({ childrenOf: "lead" })).map(({ name, background }) => [name, background])).toEqual([["w-a", undefined], ["w-b", undefined]]);
});

it("shows the last words of an idle child, cut to one line", async () => {
  child("w-a", { notice: `Done:\n${"word ".repeat(100)}` });
  const [, words, ...rest] = await lines();
  expect(words).toMatch(/^ {4}Done: word word/);
  expect(words!.length).toBeLessThanOrEqual(205);
  expect(rest).toEqual([]);
});

it.each([
  ["takes the words and the time from the log when no hook told of the end", 60, ["w-a | idle | 1h | nothing runs", " | All green."]],
  ["does not show an answer from before a resume", 360, ["w-a | idle | now | nothing runs"]],
])("%s", async (_name, answered, shown) => {
  child("w-a", { statusEnteredAt: ago(0) });
  shells("w-a", 0);
  const end = { type: "assistant", timestamp: ago(answered), message: { stop_reason: "end_turn", content: [{ type: "text", text: "All green." }] } };
  writeFileSync(join(home, ".claude", "projects", encodeClaudeCwd(CWD), "id-w-a.jsonl"), `${JSON.stringify(end)}\n`);
  expect((await lines()).map((line) => line.replace(/ {2,}/g, " | "))).toEqual(shown);
});

it("takes the name of the lead, and says when there is none", async () => {
  child("w-a");
  expect(await handleAgent(["list", "--children", "lead"], { json: true })).toMatchObject({ ok: true, value: [{ name: "w-a" }] });
  await expect(handleAgent(["list", "--children", "nobody"], { json: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(handleAgent(["list", "--children", "lead", "--all"], { json: true })).rejects.toMatchObject({ code: "USAGE" });
});

it("says that there are no children", async () => {
  expect(await lines()).toEqual(["No live children."]);
});
