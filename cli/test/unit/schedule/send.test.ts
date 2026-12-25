/** The prompt of a schedule in a session that lives: over a fake tmux, and with a stub `yaco`. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { parseAgentMessages } from "../../../src/lib/core/agent/agent-message.ts";
import { runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { isValidSessionHandle, type SessionState } from "../../../src/lib/core/agent/model.ts";
import { readState, writeState } from "../../../src/lib/core/agent/session-state.ts";
import { sendScheduled } from "../../../src/lib/core/schedule/send.ts";

const RULE = "─".repeat(120);
const box = (draft = "") => `${RULE}\n❯ ${draft}\n${RULE}\n  status`;
const m = vi.hoisted(() => ({ screen: "", sent: [] as string[] }));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<object>()),
  captureScreen: () => m.screen,
  hasSession: () => true,
  sendKeys: (_name: string, text: string, look: (typed: string, images: number, screen: string) => void) => {
    look("", 0, m.screen);
    m.sent.push(text);
  },
}));

const STATE: SessionState = {
  handle: "watch", provider: "claude", sessionPath: "/tmp/watch", pid: 0, sessionId: "s", status: "idle",
  createdAt: "2026-12-24T00:00:00.000Z", spawnedBy: "schedule", pastTurns: ["first"],
};
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-schedule-send-"));
  vi.stubEnv("YACO_HOME", dir);
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", undefined);
  Object.assign(m, { screen: box(), sent: [] });
  writeState(STATE);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const send = (text: string) => sendExclusive("watch", text, { scheduled: true });
const prompt = (text: string, turn: string) =>
  runHookEventForSession(readState("watch")!, "UserPromptSubmit", { session_id: "s", prompt: text, prompt_id: turn });

describe("yaco agent send --scheduled", () => {
  it("is a message of the schedule, not of the user", async () => {
    await send("look at\nthe issues");
    expect(parseAgentMessages(m.sent[0]!)).toEqual([{ from: "yaco-schedule", text: "look at\nthe issues" }]);
    await prompt(m.sent[0]!, "t1");
    expect(readState("watch")).toMatchObject({ status: "processing" });
    expect(readState("watch")!.userAt).toBeUndefined();
    expect(isValidSessionHandle("yaco-schedule")).toBe(false);
  });

  it("sends a slash command as it is, and only that one is not of the user", async () => {
    await send("/triage now");
    expect(m.sent[0]!.trim()).toBe("/triage now");
    await prompt("/triage now", "t1");
    expect(readState("watch")!.userAt).toBeUndefined();
    await prompt("/triage now", "t2");
    expect(readState("watch")!.userAt).toBeDefined();
  });

  it.each(["processing", "blocked", "starting"] as const)("refuses a session that is %s", async (status) => {
    writeState({ ...STATE, status });
    await expect(send("look")).rejects.toThrow(`the session is ${status}`);
    expect(m.sent).toEqual([]);
  });

  it("refuses an input box with a draft, and a dialog", async () => {
    m.screen = box("my words");
    await expect(send("look")).rejects.toThrow("holds unsent text");
    m.screen = readFileSync(new URL("../../fixtures/screens/dialog/claude-limit-wide.ansi", import.meta.url), "utf-8");
    await expect(send("look")).rejects.toThrow("a dialog can be open");
    m.screen = "Do you want to proceed?\n ❯ 1. Yes\n   2. No";
    await expect(send("look")).rejects.toThrow("a dialog can be open");
    expect(m.sent).toEqual([]);
  });
});

describe("sendScheduled", () => {
  const stub = (body: string) => {
    writeFileSync(join(dir, "yaco"), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, "yaco"), 0o755);
    vi.stubEnv("YACO_PATH", join(dir, "yaco"));
  };

  it("gives the text and the conversation to `yaco agent send`", async () => {
    stub(`echo "$@" > '${dir}/args'; cat > '${dir}/text'`);
    expect(await sendScheduled(STATE, "it's\ntwo lines")).toBeNull();
    expect(readFileSync(join(dir, "args"), "utf-8").trim()).toBe("agent send watch --scheduled --conversation s --stdin --json");
    expect(readFileSync(join(dir, "text"), "utf-8")).toBe("it's\ntwo lines");
  });

  it("gives the reason of a refusal, also of one that reads no text", async () => {
    stub(`echo '{"ok":false,"error":{"code":"CONFLICT","message":"unsent text"}}' >&2; exit 4`);
    expect(await sendScheduled(STATE, "x".repeat(500_000))).toBe("unsent text");
  });
});
