/** The stale check of a `processing` session: a dialog that no hook reported makes it
 *  `blocked`, and nothing that only looks like a dialog does. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileSession } from "../../../src/commands/agent/status.ts";
import { blockedOnScreen } from "../../../src/lib/core/agent/asking-screen.ts";
import { processHookEvent, runHookEventForSession } from "../../../src/lib/core/agent/hook-event.ts";
import { readState, statePath, updateState, writeState, type SessionState } from "../../../src/lib/core/agent/session-state.ts";

const m = vi.hoisted(() => ({ screen: "", captures: 0, onCapture: () => {} }));
vi.mock("../../../src/lib/core/sleep.ts", () => ({ sleepSync: () => {} }));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => {
  const look = () => { m.captures++; m.onCapture(); return m.screen; };
  return { ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()), captureScreen: look, capturePane: look };
});

const SCREENS = new URL("../../fixtures/screens/", import.meta.url);
const screen = (path: string) => readFileSync(new URL(`${path}.ansi`, SCREENS), "utf-8");
const names = (folder: string) => readdirSync(new URL(folder, SCREENS)).map((file) => file.replace(".ansi", ""));
const probe = { alive: () => true, agentPid: () => 1, mayAsk: () => true };
const STATE: SessionState = {
  handle: "worker", provider: "claude", sessionPath: "/tmp/lost", pid: 1, sessionId: "s", status: "processing",
  createdAt: "2026-12-24T00:00:00.000Z",
};
const providerOf = (name: string) => name.split("-")[0]!;
const reasonOn = (raw: string, provider: string) => blockedOnScreen({ ...STATE, provider }, raw)?.blockReason;

describe("reconcile", () => {
  const ENV = { ...process.env };
  let dir: string;
  const age = () => { const past = new Date(Date.now() - 20_000); utimesSync(statePath("worker"), past, past); };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "yaco-lost-"));
    delete process.env["YACO_AGENT_SESSIONS_DIR"];
    Object.assign(process.env, { YACO_HOME: dir, HOME: dir });
    Object.assign(m, { screen: screen("dialog/claude-perm-bash"), captures: 0, onCapture: () => {} });
    writeState(STATE);
    age();
  });
  afterEach(() => {
    process.env = { ...ENV };
    rmSync(dir, { recursive: true, force: true });
  });

  it("a dialog blocks the session, and an open input box lets it go on", async () => {
    await reconcileSession("worker", probe);
    expect(readState("worker")).toMatchObject({ status: "blocked", blockReason: "permission", notice: expect.stringMatching(/\S/) });
    age();
    await reconcileSession("worker", probe);
    expect(readState("worker")?.status).toBe("blocked");
    m.screen = screen("box/claude-busy-wide");
    await reconcileSession("worker", probe);
    expect(readState("worker")).toMatchObject({ status: "processing" });
    expect(readState("worker")?.notice).toBeUndefined();
  });

  it("a hook after the block keeps its edge, so it rings once", async () => {
    await reconcileSession("worker", probe);
    const blocked = readState("worker")!;
    const next = processHookEvent(blocked, "PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } });
    expect(next).toMatchObject({ statusEnteredAt: blocked.statusEnteredAt, notice: "Bash: ls" });
  });

  it("a subagent that works does not end the block, and the main agent does", async () => {
    await reconcileSession("worker", probe);
    const blocked = readState("worker")!;
    const call = { tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t" };
    for (const event of ["PreToolUse", "PostToolUse"]) await runHookEventForSession(blocked, event, { ...call, agent_id: "a1", agent_type: "general" });
    expect(readState("worker")).toEqual(blocked);
    await runHookEventForSession(blocked, "PostToolUse", { ...call, agent_id: "" });
    expect(readState("worker")?.status).toBe("processing");
  });

  it("a hook that writes during the look wins", async () => {
    m.onCapture = () => { m.onCapture = () => {}; updateState(STATE, (state) => ({ ...state, status: "idle" })); };
    await reconcileSession("worker", probe);
    expect(readState("worker")?.status).toBe("idle");
  });

  it("a state that a hook wrote just now is not checked", async () => {
    writeState(STATE);
    await reconcileSession("worker", probe);
    expect([readState("worker")?.status, m.captures]).toEqual(["processing", 0]);
  });

  it("a screen that moves is not looked at for a dialog", async () => {
    m.screen = screen("box/claude-busy-wide");
    await reconcileSession("worker", { ...probe, mayAsk: () => false });
    const moving = m.captures;
    m.captures = 0;
    age();
    await reconcileSession("worker", probe);
    expect(m.captures).toBe(moving + 1);
  });
});

describe("a dialog", () => {
  it.each(names("dialog").filter((name) => name.includes("-perm-")))("%s asks for a permission", (name) => {
    expect(reasonOn(screen(`dialog/${name}`), providerOf(name))).toBe("permission");
  });

  it("of a tool that Chat does not know asks too", () => {
    const fetch = screen("dialog/claude-perm-bash").replace("Bash command", "Fetch");
    expect(blockedOnScreen(STATE, fetch)).toMatchObject({ blockReason: "permission" });
    expect(blockedOnScreen(STATE, fetch)?.notice).toBeUndefined();
  });

  it.each(["claude-single-open", "claude-three-review-wide", "codex-single-open"])("%s is a question", (name) => {
    expect(reasonOn(screen(`dialog/${name}`), providerOf(name))).toBe("question");
  });
});

describe("no dialog", () => {
  const PLAIN = /\x1b\[[\d;]*m/g;
  const dialogs = [...names("dialog")].filter((name) => /-perm-|-single-open/.test(name));

  it.each(names("box"))("%s", (name) => {
    expect(reasonOn(screen(`box/${name}`), providerOf(name))).toBeUndefined();
  });

  it.each(["claude-list-narrow", "claude-model-narrow", "claude-model-wide", "codex-list-wide", "codex-model-wide", "codex-ruled-model-narrow"])(
    "the menu %s", (name) => { expect(reasonOn(screen(`dialog/${name}`), providerOf(name))).toBeUndefined(); },
  );

  it.each(dialogs)("%s in the text above an input box", (name) => {
    for (const box of names("box").filter((box) => providerOf(box) === providerOf(name))) {
      const raw = screen(`dialog/${name}`).trimEnd();
      expect(reasonOn(`${raw}\n\n${screen(`box/${box}`)}`, providerOf(name)), box).toBeUndefined();
    }
  });

  it.each(dialogs)("%s quoted at the end of the screen, as an answer or a view of a file indents it", (name) => {
    const quoted = screen(`dialog/${name}`).replace(PLAIN, "").trimEnd().split("\n");
    for (const start of ["  ", "● ", "⎿  ", "12 ", "> "]) {
      expect(reasonOn(quoted.map((line) => start + line).join("\n"), providerOf(name)), start).toBeUndefined();
    }
  });

  it.each(dialogs)("%s with a line below it, or without its last one", (name) => {
    const lines = screen(`dialog/${name}`).trimEnd().split("\n");
    expect(reasonOn([...lines, "  Showing detailed transcript · ctrl+o to toggle"].join("\n"), providerOf(name))).toBeUndefined();
    const footer = lines.findLastIndex((line) => /esc to |enter to /i.test(line));
    expect(reasonOn(lines.slice(0, footer).join("\n"), providerOf(name))).toBeUndefined();
  });
});
