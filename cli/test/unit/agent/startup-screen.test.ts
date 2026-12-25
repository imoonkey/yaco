/** A start that stops at a screen that yaco does not know needs the user. A slow start does
 *  not, and no command answers such a screen. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForAgentCompletion } from "../../../src/commands/agent/output.ts";
import { runStart } from "../../../src/commands/agent/index.ts";
import { sendExclusive } from "../../../src/commands/agent/send.ts";
import { reconcileSession, resolveSession } from "../../../src/commands/agent/status.ts";
import { applyHookEvent } from "../../../src/lib/core/agent/hook-event.ts";
import { stripAnsi } from "../../../src/lib/core/agent/model.ts";
import { screenText } from "../../../src/lib/core/agent/startup-screen.ts";
import { readState, statePath, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const m = vi.hoisted(() => ({ onSleep: () => {}, screens: [] as string[], keys: [] as string[] }));
vi.mock("../../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  let slept = 0;
  Date.now = () => now() + slept;
  return { sleepSync: (ms: number) => { slept += ms; m.onSleep(); } };
});
vi.mock("../../../src/commands/agent/start.ts", async (original) => ({
  ...(await original<typeof import("../../../src/commands/agent/start.ts")>()),
  requireProviderExecutable: () => {},
  start: () => ({ handle: "worker", status: "blocked", blockReason: "trust" }),
}));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => {
  const look = () => (m.screens.length > 1 ? m.screens.shift()! : m.screens[0]!);
  return {
    ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()),
    captureScreen: look, capturePane: () => stripAnsi(look()), hasSession: () => true, checkSessionAlive: () => true,
    sendKeys: (_handle: string, text: string, beforeKey: (pasted: number, attached: number) => void) => { beforeKey(0, 0); m.keys.push(text); },
  };
});

const screen = (path: string) => readFileSync(new URL(`../../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
const API_KEY = [
  "\x1b[38;2;255;193;7m" + "─".repeat(100) + "\x1b[39m",
  "  \x1b[1mDetected a custom API key in your environment\x1b[0m", "",
  "  ANTHROPIC_API_KEY: sk-ant-...AA", "", "  Do you want to use this API key?", "",
  "    Yes", "  \x1b[34m❯ No (recommended)\x1b[39m", "", "  \x1b[2mEnter to confirm · Esc to cancel\x1b[0m", "",
].join("\n");
const SIGN_IN = "\n  Welcome to Codex\n\n> 1. Sign in with ChatGPT\n  2. Provide your own API key\n\n  Press enter to continue\n";
const BOX = screen("box/claude-empty-wide");
const BUSY = "\n  Booting MCP server: docs (72s · esc to interrupt)\n";
const probe = { alive: () => true, agentPid: () => 1, mayAsk: () => false };
const ENV = { ...process.env };
let dir: string;

const start = (ageMs: number, more: Partial<SessionState> = {}) => {
  const createdAt = new Date(Date.now() - ageMs).toISOString();
  writeState({
    handle: "worker", provider: "claude", sessionPath: dir, pid: 1, sessionId: "", status: "starting", createdAt, statusEnteredAt: createdAt, ...more,
  });
  const written = new Date(createdAt);
  utimesSync(statePath("worker"), written, written);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-startup-"));
  mkdirSync(join(dir, "home"));
  for (const key of ["YACO_AGENT_SESSIONS_DIR", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete process.env[key];
  Object.assign(process.env, { YACO_HOME: dir, HOME: join(dir, "home") });
  m.keys = [];
  m.onSleep = () => {};
});
afterEach(() => {
  process.env = { ...ENV };
  rmSync(dir, { recursive: true, force: true });
});

describe("the status", () => {
  it.each([
    ["claude", API_KEY, "Detected a custom API key in your environment"],
    ["codex", SIGN_IN, "Sign in with ChatGPT"],
  ])("of a stopped start of %s is blocked, with the screen as the notice", async (provider, shown, text) => {
    m.screens = [shown];
    start(90_000, { provider });
    expect(await resolveSession("worker", probe)).toMatchObject({ status: "blocked", notice: expect.stringContaining(text) });
    expect(readState("worker")?.status).toBe("starting"); // A read writes nothing.
    await reconcileSession("worker", probe);
    expect(readState("worker")).toMatchObject({ status: "blocked", notice: expect.not.stringMatching(/[─\n\x1b]/) });
    expect(readState("worker")?.blockReason).toBeUndefined();
  });

  it("stays the same block while the screen stays", async () => {
    m.screens = [API_KEY];
    start(400_000);
    await reconcileSession("worker", probe);
    const blocked = readState("worker")!;
    const past = new Date(Date.now() - 20_000);
    utimesSync(statePath("worker"), past, past);
    await reconcileSession("worker", probe);
    expect(readState("worker")).toEqual(blocked);
  });

  it.each([
    ["a start of less than a minute", 50_000, [API_KEY]],
    ["an empty screen", 90_000, ["\n\n"]],
    ["an input box", 90_000, [BOX]],
    ["a provider at work", 90_000, [BUSY]],
    ["a box in the second look", 90_000, [API_KEY, BOX]],
  ])("of %s stays starting", async (_, age, screens) => {
    m.screens = screens;
    start(age);
    await reconcileSession("worker", probe);
    expect(readState("worker")?.status).toBe("starting");
  });

  it("of a screen that stays empty for more than 5 minutes is blocked", async () => {
    m.screens = ["\n\n"];
    start(310_000);
    await reconcileSession("worker", probe);
    expect(readState("worker")).toMatchObject({ status: "blocked", notice: "The terminal is empty" });
  });

  it("goes on when the input box opens, or with the first hook", async () => {
    m.screens = [BOX];
    start(90_000, { status: "blocked", notice: "Sign in" });
    const blocked = readState("worker")!;
    expect(applyHookEvent(blocked, "SessionStart", "s", true)?.status).toBe("idle");
    expect(applyHookEvent(blocked, "UserPromptSubmit", "s", true)?.status).toBe("processing");
    await reconcileSession("worker", probe);
    expect(readState("worker")?.status).toBe("idle");
    expect(readState("worker")?.notice).toBeUndefined();
  });

  it("goes on to idle when the log of a resumed session ends in a turn", async () => {
    const id = "019a0000-0000-7000-8000-000000000001";
    const logs = join(dir, "home", ".codex", "sessions", "2026", "01", "01");
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, `rollout-2026-01-01T00-00-00-${id}.jsonl`), [
      { type: "session_meta", payload: { id, cwd: dir } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
    ].map((record) => JSON.stringify({ timestamp: "2026-01-01T00:00:00.000Z", ...record }) + "\n").join(""));
    start(90_000, { provider: "codex", sessionId: id, status: "blocked", notice: "Sign in" });
    m.screens = [screen("box/codex-busy-wide")]; // It starts its MCP servers.
    await reconcileSession("worker", probe);
    expect(readState("worker")).toMatchObject({ status: "blocked", notice: "Sign in" });
    m.screens = [screen("box/codex-empty-narrow")];
    await reconcileSession("worker", probe);
    expect(readState("worker")?.status).toBe("idle");
  });
});

describe("the text of a screen", () => {
  it.each([
    ["a field", "  API key\n  │ hunter2 │\n  Press enter to save", "hunter2"],
    ["a key", "  API key sk-proj-SECRET1234567890", "SECRET"],
    ["a short key", "  API key sk-abc", "abc"],
    ["a token", "  Paste code here > aZ3kf9Qm2LxPq81TnVb7Rw", "aZ3kf9"],
    ["an address", "  Open https://example.com/oauth?code=abc", "abc"],
  ])("has no secret from %s", (_, shown, secret) => {
    expect(screenText(shown)).not.toContain(secret);
    expect(screenText(shown)).toMatch(/API key|Paste code|Open/);
  });
});

describe("a send", () => {
  it.each(["starting", "blocked"] as const)("to a %s session presses nothing and says what the screen shows", async (status) => {
    m.screens = [API_KEY];
    start(5_000, { status });
    await expect(sendExclusive("worker", "fix it")).rejects.toMatchObject({
      code: "CONFLICT", message: expect.stringContaining("Detected a custom API key"),
    });
    expect(m.keys).toEqual([]);
  });

  it("goes out when the box is open again", async () => {
    m.screens = [BOX];
    start(90_000, { status: "blocked" });
    await sendExclusive("worker", "fix it");
    expect(m.keys).toHaveLength(1);
  });
});

describe("a wait", () => {
  const wait = () => waitForAgentCompletion("worker", { kind: "from-start" }, { timeoutMs: 1000, pollMs: 5, isAlive: () => true });

  it("ends at an unknown screen with its text, and writes the block", async () => {
    m.screens = [API_KEY];
    start(90_000);
    await expect(wait()).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Detected a custom API key") });
    expect(readState("worker")?.status).toBe("blocked");
  });

  it.each([["a slow start", 5_000, API_KEY], ["an open box", 90_000, BOX]])("goes on for %s", async (_, age, shown) => {
    m.screens = [shown];
    start(age);
    await expect(wait()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(readState("worker")?.status).toBe("starting");
  });

  it("goes on when a hook comes between the two looks", async () => {
    m.screens = [API_KEY];
    start(90_000);
    m.onSleep = () => { writeState({ ...readState("worker")!, status: "processing", statusEnteredAt: new Date().toISOString() }); };
    await expect(wait()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(readState("worker")?.status).toBe("processing");
  });

  it("goes on while the screen is empty after the answer", async () => {
    m.screens = ["\n\n"];
    start(90_000, { status: "blocked" });
    await expect(wait()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("shows the text of a welcome screen without its decoration", () => {
    const welcome = "Welcome to Claude Code v2.1.358\n......................\n     *          ▓▓░\n *\n Let's get started.\n Choose 1.5 or a*b...\n";
    expect(screenText(welcome)).toBe("Welcome to Claude Code v2.1.358 Let's get started. Choose 1.5 or a*b...");
  });

  it("after a start that waits for a trust review ends at once", async () => {
    await expect(runStart(["codex", "--wait", "fix it"], { json: false })).rejects.toMatchObject({
      code: "CONFLICT", message: expect.stringContaining("trust review"),
    });
  });
});

describe("the text of a start", () => {
  const isTTY = process.stdout.isTTY;
  const tmux = process.env["TMUX"];
  afterEach(() => {
    process.stdout.isTTY = isTTY;
    if (tmux === undefined) delete process.env["TMUX"];
    else process.env["TMUX"] = tmux;
  });
  const text = async (tty: boolean, inTmux = false) => {
    process.stdout.isTTY = tty;
    if (inTmux) process.env["TMUX"] = "/tmp/x,1,0";
    else delete process.env["TMUX"];
    const result = await runStart(["claude", "hello"], { json: false });
    return result.ok && (result.value as { text: string }).text;
  };

  it("in a terminal says how to open the session, and is only the handle for a script", async () => {
    expect(await text(true)).toContain("worker\nopen it: tmux attach -t worker ");
    expect(await text(true, true)).toBe("worker\nopen it: tmux switch-client -t worker\n");
    expect(await text(false)).toBe("worker\n");
  });
});
