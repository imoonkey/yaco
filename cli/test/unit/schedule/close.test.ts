/** Which session of an old run stays open. */
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fake = vi.hoisted(() => ({ isAttached: false, states: [] as object[], background: {} as object | null, asks: false }));
vi.mock("../../../src/lib/core/agent/tmux.ts", () => ({ isAttached: () => fake.isAttached }));
vi.mock("../../../src/lib/core/agent/session-state.ts", () => ({
  readStates: () => fake.states,
  resolveRenamedHandle: (handle: string) => (handle === "old-name" ? "watch-1" : handle),
}));
vi.mock("../../../src/lib/core/agent/providers/last-turn.ts", () => ({
  readLastTurn: async () => ({ answer: null, background: fake.background }),
  hasOpenQuestion: async () => fake.asks,
}));

import type { SessionState } from "../../../src/lib/core/agent/model.ts";
import { isInUse } from "../../../src/lib/core/schedule/close.ts";

const originalHome = process.env["YACO_HOME"];
const home = mkdtempSync(join(tmpdir(), "yaco-schedule-close-"));
afterAll(() => {
  if (originalHome === undefined) delete process.env["YACO_HOME"];
  else process.env["YACO_HOME"] = originalHome;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  process.env["YACO_HOME"] = home;
  rmSync(join(home, "ui-state"), { recursive: true, force: true });
  Object.assign(fake, { isAttached: false, states: [], background: {}, asks: false });
  rmSync(join(home, "asks"), { recursive: true, force: true });
});

const session = (provider = "claude") => ({ handle: "watch-1", provider }) as SessionState;
const uiState = (name: string, text: string) => {
  mkdirSync(join(home, "ui-state"), { recursive: true });
  writeFileSync(join(home, "ui-state", name), text);
};
const pin = (text: string) => uiState("pinned-sessions.json", text);

it("is not in use with none of these", async () => {
  pin('{"demo": ["watch-2"]}');
  fake.states = [{ handle: "x", parentSession: "watch-2" }];
  expect(await isInUse(session())).toBe(false);
});

it("is in use when it is open, pinned or a parent", async () => {
  fake.isAttached = true;
  expect(await isInUse(session())).toBe(true);
  fake.isAttached = false;
  fake.states = [{ handle: "x", parentSession: "watch-1" }];
  expect(await isInUse(session())).toBe(true);
  fake.states = [];
  pin('{"demo": ["watch-1"]}');
  expect(await isInUse(session())).toBe(true);
});

it("is in use when it was pinned or read under its old name", async () => {
  pin('{"demo": ["old-name"]}');
  expect(await isInUse(session())).toBe(true);
  pin("{}");
  uiState("unread-watermarks.json", '{"sessionReadAt": {"demo::old-name": 1}}');
  expect(await isInUse({ ...session(), statusEnteredAt: new Date().toISOString() })).toBe(true);
});

it("is in use with work in the background, or when Claude does not tell", async () => {
  fake.background = { shell: 1 };
  expect(await isInUse(session())).toBe(true);
  expect(await isInUse(session("codex"))).toBe(true);
  fake.background = null;
  expect(await isInUse(session())).toBe(true);
  expect(await isInUse(session("codex"))).toBe(false);
});

it("is in use for a day when the user read it: it can be open in Chat", async () => {
  uiState("unread-watermarks.json", '{"sessionReadAt": {"demo::watch-1": 1}}');
  const idleFor = (hours: number) => ({ ...session(), statusEnteredAt: new Date(Date.now() - hours * 3_600_000).toISOString() });
  expect(await isInUse(idleFor(23))).toBe(true);
  expect(await isInUse(idleFor(25))).toBe(false);
  expect(await isInUse({ ...idleFor(1), handle: "watch-2" })).toBe(false);
});

it("is in use while a question of it is open: in the bell, in Chat, or one that cannot be read", async () => {
  const asking = { ...session(), sessionId: "conversation-1" };
  mkdirSync(join(home, "asks"));
  const ask = (sessionId: string, text = JSON.stringify({ sessionId, id: "q", at: "2026-12-25T09:00:00Z", question: "Merge?", options: [], otherwise: "no" })) =>
    writeFileSync(join(home, "asks", `${sessionId}.q.json`), text);
  ask("conversation-2");
  expect(await isInUse(asking)).toBe(false);
  ask("conversation-1");
  expect(await isInUse(asking)).toBe(true);
  ask("conversation-1", "{");
  expect(await isInUse(asking)).toBe(true);
  rmSync(join(home, "asks", "conversation-1.q.json"));
  fake.asks = true;
  expect(await isInUse(asking)).toBe(true);
});

it("does not guess when the pins cannot be read", async () => {
  pin("{");
  await expect(isInUse(session())).rejects.toThrow();
});
