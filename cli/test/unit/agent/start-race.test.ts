/** A start holds its name from the choice to the tmux session, and presses a startup key
 *  only in the session that it made. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kill } from "../../../src/commands/agent/kill.ts";
import { start } from "../../../src/commands/agent/start.ts";
import { readState, renameState, statePath, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const m = vi.hoisted(() => ({
  slept: 0, live: new Set<string>(), keys: [] as string[], screen: "",
  onCreate: (_handle: string) => {}, onLook: (_handle: string) => {}, onCapture: (_handle: string) => {}, onKey: (_handle: string) => {},
  typed: [] as string[], onLock: () => {}, agentPid: (): number | null => 1,
}));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  Date.now = () => now() + m.slept;
  return { sleepSync: (ms: number) => { m.slept += ms; } };
});
vi.mock("../../../src/lib/core/which.ts", () => ({ which: (name: string) => `/bin/${name}` }));
vi.mock("../../../src/lib/core/agent/guarded-input.ts", async (original) => {
  const real = await original<typeof import("../../../src/lib/core/agent/guarded-input.ts")>();
  return { ...real, withSendLockSync: <T>(handle: string, command: string, fn: () => T) => { m.onLock(); return real.withSendLockSync(handle, command, fn); } };
});
vi.mock("../../../src/lib/core/agent/lifecycle.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/lifecycle.ts")>()),
  ensureHooks: () => {}, buildWrappedCommand: () => "true",
}));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: (handle: string) => { const is = m.live.has(handle); m.onLook(handle); return is; },
  checkSessionAlive: (handle: string) => m.live.has(handle),
  createSession: (handle: string) => { m.onCreate(handle); m.live.add(handle); },
  killSession: (handle: string) => { m.live.delete(handle); },
  capturePane: (handle: string) => { m.onCapture(handle); return m.screen; },
  captureScreen: () => m.screen,
  sendRawKeys: (handle: string, key: string) => { m.onKey(handle); m.keys.push(key); m.screen = "› "; },
  sendKeys: (_handle: string, text: string) => { m.typed.push(text); },
  getAgentPid: () => m.agentPid(),
  startOscColorQueryResponder: () => {},
}));

const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/start", pid: 1, sessionId: "s", status: "idle", createdAt: "2026-12-23T00:00:00.000Z",
};
const TRUST = "Trust this folder?\n› 1. Trust and continue\n  2. Back";
const ENV = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-start-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  Object.assign(process.env, { YACO_HOME: dir, HOME: dir });
  const nothing = () => {};
  Object.assign(m, { live: new Set(["worker"]), keys: [], typed: [], screen: "❯ ", agentPid: () => 1, onLock: nothing, onCreate: nothing, onLook: nothing, onCapture: nothing, onKey: nothing });
  writeState(STATE);
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
const locked = expect.objectContaining({ code: "LOCK" });

it("holds a name with a suffix until its tmux session exists", () => {
  m.onCreate = (handle) => { expect(() => kill(handle)).toThrow(locked); };
  expect(start("claude", ["--name", "worker"]).handle).toBe("worker-2");
  expect(readState("worker-2")).not.toBeNull();
  expect(m.live.has("worker-2")).toBe(true);
});

it("finds the process of a slow start later", () => {
  const before = m.slept;
  m.screen = "";
  m.agentPid = () => (m.slept - before > 5000 ? 7 : null);
  expect(start("claude", ["--name", "other"]).pid).toBe(7);
});

it("takes the next name when another start was faster", () => {
  const rival = { ...STATE, handle: "worker-2" };
  m.onLook = (handle) => { if (handle === "worker-2" && !readState(handle)) { writeState(rival); m.live.add(handle); } };
  expect(start("claude", ["--name", "worker"]).handle).toBe("worker-3");
  expect(readState("worker-2")).toEqual(rival);
});

it.each([
  ["a resume", [], "old-id"],
  ["a fork, which is another conversation", ["--fork-session"], ""],
])("%s starts with the right id", (_, flags, expected) => {
  let first: SessionState | null = null;
  m.onCreate = (handle) => { first = readState(handle); };
  start("claude", ["--name", "other", "--resume", "old-id", ...flags]);
  expect(first).toMatchObject({ sessionId: expected });
});

it("no other session can take the name before a startup key", () => {
  m.screen = TRUST;
  m.onKey = (handle) => { expect(() => kill(handle)).toThrow(locked); };
  start("codex", ["--name", "other"]);
  expect(m.keys.length).toBeGreaterThan(0);
});

it.each([
  ["a later session", (handle: string) => writeState({ ...STATE, handle })],
  ["a session that is gone", (handle: string) => rmSync(statePath(handle), { force: true })],
])("%s gets no startup key", (_, change) => {
  m.screen = TRUST;
  let looks = 0;
  // After the creation: the poll looks for the tmux session first.
  m.onLook = (handle) => { if (m.live.has(handle) && ++looks === 1) change(handle); };
  try { start("codex", ["--name", "other"]); } catch { /* It says that its session died. */ }
  expect(looks).toBeGreaterThan(0);
  expect(m.keys).toEqual([]);
});

it.each([["claude", "❯ "], ["codex", "\x1b[1m›\x1b[0m "]])("goes on with a %s session that is renamed during its start", (provider, screen) => {
  m.screen = screen;
  let looks = 0;
  m.onLook = (handle) => {
    if (handle !== "other" || !m.live.has(handle) || ++looks !== 1) return;
    m.live.delete("other");
    m.live.add("later");
    renameState("other", "later");
  };
  const started = start(provider, ["--name", "other"]);
  expect(looks).toBeGreaterThan(0);
  expect(started).toMatchObject({ handle: "later", pid: 1, status: "idle" });
  expect(readState("later")).toEqual(started);
  expect(readState("other")).toBeNull();
  expect(m.typed.filter((text) => text.includes("other")), "the rename types its own title").toEqual([]);
});

it("waits for the state of a rename that tmux has already", () => {
  let looks = 0;
  m.onLook = (handle) => {
    if (handle !== "other" || !m.live.has(handle) || ++looks !== 1) return;
    m.live.delete("other");
    m.live.add("later");
    // The state moves when the start asks for the lock, which the rename holds until then.
    m.onLock = () => { m.onLock = () => {}; renameState("other", "later"); };
  };
  expect(start("claude", ["--name", "other"]).handle).toBe("later");
});

it("does not say that a killed session died", () => {
  let looks = 0;
  m.onLook = (handle) => { if (m.live.has(handle) && handle === "other" && ++looks === 1) kill("other"); };
  expect(() => start("claude", ["--name", "other"])).toThrow('Session "other" ended during its start');
});

it("sessions that start in the same millisecond have different start times", () => {
  vi.spyOn(Date.prototype, "toISOString").mockReturnValue("2026-12-24T10:00:00.123Z");
  try {
    const times = ["a", "b", "c", "d"].map((name) => start("claude", ["--name", name]).createdAt);
    // Two of the four can be equal by chance, once in about 170 runs.
    expect(new Set(times).size).toBeGreaterThan(2);
    for (const time of times) expect(Date.parse(time)).toBe(Date.parse("2026-12-24T10:00:00.123Z"));
  } finally {
    vi.restoreAllMocks();
  }
});
