import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { openTurn, setStatus, type SessionState } from "../../../src/lib/core/agent/model.ts";
import { readState, updateState, writeState } from "../../../src/lib/core/agent/session-state.ts";

const m = vi.hoisted(() => ({ screen: "", pasted: [] as string[], drafts: [] as string[], caller: null as unknown, deliver: null as null | ((text: string) => boolean), onOpen: () => {} }));
vi.mock("../../../src/lib/core/agent/whoami.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/whoami.ts")>()), callingAgent: () => m.caller,
}));
vi.mock("../../../src/lib/core/agent/inbox.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/inbox.ts")>()),
  openInbox: async () => (m.onOpen(), m.deliver) && { deliver: async (text: string) => m.deliver!(text) },
}));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
  hasSession: () => true,
  captureScreen: () => m.screen,
  sendKeys: (_: string, text: string) => { m.pasted.push(text); },
  pasteText: (_: string, chunks: string[]) => { m.drafts.push(chunks.join("")); },
}));

const screen = (name: string) => readFileSync(new URL(`../../fixtures/screens/${name}.ansi`, import.meta.url), "utf-8");
const PARENT = { handle: "boss", createdAt: "b", sessionId: "boss-id" };
const AT = "2026-12-25T00:00:00.000Z";
const CONFLICT = expect.objectContaining({ code: "CONFLICT" });
let dir: string;

const session = (extra: Partial<SessionState> = {}) => writeState({
  handle: "w", provider: "claude", sessionPath: "/tmp/w", pid: 1, sessionId: "w-id", status: "idle", createdAt: AT, statusEnteredAt: AT,
  parentSession: "boss", parentCreatedAt: "b", ...extra,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-send-inbox-"));
  vi.stubEnv("YACO_HOME", dir);
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", "");
  vi.stubEnv("YACO_AGENT_SPAWNED_BY", "");
  Object.assign(m, { screen: screen("box/claude-empty-wide"), pasted: [], drafts: [], caller: PARENT, deliver: null, onOpen: () => {} });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("a message that is delivered is not pasted, and the session works", async () => {
  session();
  const delivered: string[] = [];
  m.deliver = (text) => { delivered.push(text); return true; };
  await sendExclusive("w", "go");
  expect(delivered).toEqual(['<yaco-message from="boss">\ngo\n</yaco-message>']);
  expect(m.pasted).toEqual([]);
  expect(readState("w")?.status).toBe("processing");
});

it("a session at its limit keeps that state until its turn begins", async () => {
  session({ idleReason: "limit" });
  m.deliver = () => true;
  await sendExclusive("w", "go");
  expect(readState("w")).toMatchObject({ status: "idle", idleReason: "limit" });
});

it("without an inbox a refused message does not touch the state", async () => {
  session();
  const seen: unknown[] = [];
  m.onOpen = () => { seen.push(readState("w")?.status); };
  m.screen = screen("dialog/claude-perm-bash");
  await expect(sendExclusive("w", "go")).rejects.toThrow(CONFLICT);
  expect([seen, readState("w")?.statusEnteredAt]).toEqual([["idle"], AT]);
});

it("not in the log: no paste, and the status goes back, but not when a turn began", async () => {
  session();
  m.deliver = () => false;
  await expect(sendExclusive("w", "go")).rejects.toThrow(CONFLICT);
  expect(readState("w")?.status).toBe("idle");
  m.deliver = () => {
    updateState(readState("w")!, (state) => { const next = { ...state }; setStatus(next, "processing"); openTurn(next, "turn-1"); return next; });
    return false;
  };
  await expect(sendExclusive("w", "go")).rejects.toThrow(CONFLICT);
  expect(readState("w")?.status).toBe("processing");
  expect(m.pasted).toEqual([]);
});

it("a question gets the answer of the parent in its dialog; a message of another agent waits in the inbox", async () => {
  const delivered: string[] = [];
  m.deliver = (text) => { delivered.push(text); return true; };
  session({ status: "blocked", blockReason: "question" });
  await sendExclusive("w", "Blue");
  expect([m.pasted, delivered]).toEqual([["Blue"], []]);
  session({ status: "blocked", blockReason: "question" });
  m.caller = { handle: "other", createdAt: "o", sessionId: "other-id" };
  await sendExclusive("w", "news");
  expect([m.pasted.length, delivered.length]).toEqual([1, 1]);
  expect(readState("w")?.status).toBe("blocked");
});

it("a message for another conversation goes nowhere", async () => {
  session();
  m.deliver = () => { throw new Error("inbox"); };
  await expect(sendExclusive("w", "go", { conversation: "old-id" })).rejects.toThrow(CONFLICT);
  expect(m.pasted).toEqual([]);
});

it("a person and a slash command go through the input box", async () => {
  m.deliver = () => { throw new Error("inbox"); };
  session();
  await sendExclusive("w", "/compact");
  m.caller = null;
  session();
  await sendExclusive("w", "hi");
  expect(m.pasted).toEqual(["/compact", "hi"]);
});

it("the prompt of a schedule goes through the input box with its mark: in the inbox it would not be of the user", async () => {
  m.deliver = () => { throw new Error("inbox"); };
  session();
  await sendExclusive("w", "look", { scheduled: true });
  expect(m.pasted).toEqual(['<yaco-message from="yaco-schedule">\nlook\n</yaco-message>']);
});

it("a draft for the user is only pasted, also when an agent leaves it", async () => {
  m.deliver = () => { throw new Error("inbox"); };
  session();
  await sendExclusive("w", "My answer: ", { draft: true }).catch(() => {}); // The screen is a picture: it does not show the text.
  expect([m.drafts, m.pasted, readState("w")?.status]).toEqual([["My answer: "], [], "idle"]);
});
