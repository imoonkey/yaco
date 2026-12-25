import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continueStopped } from "../../../src/commands/agent/continue.ts";
import { limitMenuOpen } from "../../../src/lib/core/agent/providers/limit-menu.ts";
import { readState, updateState, writeState } from "../../../src/lib/core/agent/session-state.ts";
import { setStatus, type SessionState } from "../../../src/lib/core/agent/model.ts";

const m = vi.hoisted(() => ({ screens: new Map<string, string>(), sent: [] as string[], caller: null as unknown, onEscape: (_: string) => {} }));
vi.mock("../../../src/lib/core/agent/whoami.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/whoami.ts")>()), callingAgent: () => m.caller,
}));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: () => true,
  captureScreen: (handle: string) => m.screens.get(handle)!,
  sendKeys: (handle: string, text: string) => { m.sent.push(`${handle}: ${text}`); },
  sendRawKeys: (handle: string, key: string) => { m.sent.push(`${handle} ${key}`); m.screens.set(handle, BOX); m.onEscape(handle); },
}));

const screen = (path: string) => readFileSync(new URL(`../../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
const BOX = screen("box/claude-empty-wide");
const MENU = screen("dialog/claude-limit-wide");
const MESSAGE = '<yaco-message from="yaco-app">\nThe usage limit stopped you, and it can be over now. Continue where you stopped.\n</yaco-message>';
const CONFLICT = expect.objectContaining({ code: "CONFLICT" });
const ENV = { ...process.env };
let dir: string;

const session = (handle: string, shown: string, extra: Partial<SessionState> = {}) => {
  m.screens.set(handle, shown);
  writeState({
    handle, provider: "claude", sessionPath: "/tmp/limit", pid: 1, sessionId: handle, status: "idle", idleReason: "limit",
    createdAt: "2026-12-24T00:00:00.000Z", ...extra,
  });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-continue-"));
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  delete process.env["YACO_AGENT_SPAWNED_BY"];
  Object.assign(process.env, { YACO_HOME: dir, HOME: dir });
  Object.assign(m, { screens: new Map(), sent: [], caller: null, onEscape: () => {} });
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

it.each(["wide", "narrow"])("knows the menu of the limit: %s", (width) => {
  expect(limitMenuOpen(screen(`dialog/claude-limit-${width}`))).toBe(true);
});

it.each(["box/claude-empty-wide", "dialog/claude-perm-bash", "dialog/claude-multi-open", "dialog/claude-model-wide"])("%s is not that menu", (path) => {
  expect(limitMenuOpen(screen(path))).toBe(false);
});

it("closes the menu with Escape, then sends one message, and leaves the others alone", async () => {
  session("menu", MENU);
  session("box", BOX);
  session("done", BOX, { idleReason: undefined });

  expect(await continueStopped([])).toEqual({ continued: ["box", "menu"], failed: [] });
  expect(m.sent).toEqual(["menu Escape", `box: ${MESSAGE}`, `menu: ${MESSAGE}`]);
  expect(readState("menu")?.status).toBe("processing");
});

it("sends nothing to a session that goes on when its menu is closed", async () => {
  session("queue", MENU);
  m.onEscape = () => { updateState(readState("queue")!, (state) => { const next = { ...state }; setStatus(next, "processing"); return next; }); };

  expect(await continueStopped(["queue"])).toEqual({ continued: ["queue"], failed: [] });
  expect(m.sent).toEqual(["queue Escape"]);
});

it("presses no key in another dialog, and goes on with the next session", async () => {
  session("asks", screen("dialog/claude-perm-bash"));
  session("menu", MENU);

  const { continued, failed } = await continueStopped([]);
  expect([continued, failed.map(({ handle }) => handle)]).toEqual([["menu"], ["asks"]]);
  expect(m.sent.filter((line) => line.startsWith("asks"))).toEqual([]);
});

it("a name that is not stopped or is gone does not hold back the others", async () => {
  session("done", BOX, { idleReason: "interrupted" });
  session("menu", MENU);
  const { continued, failed } = await continueStopped(["gone", "done", "menu"]);
  expect([continued, failed.map(({ handle }) => handle)]).toEqual([["menu"], ["gone", "done"]]);
  expect(m.sent).toEqual(["menu Escape", `menu: ${MESSAGE}`]);
});

it("a session that works already needs nothing", async () => {
  session("works", BOX, { status: "processing", idleReason: undefined });
  expect(await continueStopped(["works"])).toEqual({ continued: ["works"], failed: [] });
  expect(m.sent).toEqual([]);
});

it("presses no key in a session that goes on while another one has its turn", async () => {
  session("first", MENU);
  session("second", MENU);
  m.onEscape = () => { updateState(readState("second")!, (state) => { const next = { ...state }; setStatus(next, "processing"); return next; }); };

  await continueStopped(["first", "second"]);
  expect(m.sent).toEqual(["first Escape", `first: ${MESSAGE}`]);
});

it("a session that ends after its menu was closed did not continue", async () => {
  session("menu", MENU);
  m.onEscape = () => session("menu", BOX, { createdAt: "2026-12-24T01:00:00.000Z" });
  expect((await continueStopped(["menu"])).failed).toHaveLength(1);
  expect(m.sent).toEqual(["menu Escape"]);
});

it("an agent continues only its own children, by name", async () => {
  m.caller = { handle: "parent", createdAt: "p1", sessionId: "s1" };
  session("child", MENU, { parentSession: "parent", parentCreatedAt: "p1" });
  session("other", MENU, { parentSession: "parent", parentCreatedAt: "p0" });

  await expect(continueStopped([])).rejects.toEqual(CONFLICT);
  await expect(continueStopped(["child", "other"])).rejects.toEqual(CONFLICT);
  expect(m.sent).toEqual([]);
  await continueStopped(["child"]);
  expect(m.sent[1]).toContain('<yaco-message from="parent">');
});
