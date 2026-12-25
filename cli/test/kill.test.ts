import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeState,
  readState,
  type SessionState,
} from "../src/lib/core/agent/session-state.ts";
import { handleAgent } from "../src/commands/agent/index.ts";
import { kill, killAll } from "../src/commands/agent/kill.ts";
import { reclaimRequestedHandleIfDead } from "../src/commands/agent/start.ts";

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

// `vi.mock` is hoisted above every import, so the state its factory closes
// over has to be hoisted with it.
const tmux = vi.hoisted(() => ({ aliveResult: (() => true) as (handle: string) => boolean | null, killCalled: false, isAttached: false }));

vi.mock("../src/lib/core/agent/tmux.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/core/agent/tmux.ts")>()),
  checkSessionAlive: (handle: string) => tmux.aliveResult(handle),
  isAttached: () => tmux.isAttached,
  killSession: () => { tmux.killCalled = true; },
  hasSession: (handle: string) => tmux.aliveResult(handle) === true,
}));

const testPrefix = `test-kill-${process.pid}-${Date.now()}`;
const TEST_SESSION_PATH = "/tmp/multmux-test-kill";

function makeState(handle: string, overrides: Partial<SessionState> = {}): SessionState {
  return {
    handle,
    provider: "claude",
    sessionPath: TEST_SESSION_PATH,
    pid: 12345,
    sessionId: "sess-1",
    status: "idle",
    createdAt: "2026-04-12T00:00:00.000Z",
    ...overrides,
  };
}

describe("kill", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "yaco-kill-"));
    vi.stubEnv("YACO_HOME", home);
    vi.stubEnv("HOME", home);
    tmux.aliveResult = () => true;
    tmux.killCalled = false;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ["it works", { status: "processing" }, false],
    ["the user wrote to it", { userAt: "2026-04-12T00:00:00.000Z" }, false],
    ["it is open", {}, true],
  ] as const)("with ifUnused, refuses a session when %s", (_case, state, isAttached) => {
    const handle = `${testPrefix}-unused`;
    writeState(makeState(handle, state));
    tmux.isAttached = isAttached;
    expect(() => kill(handle, true)).toThrow("is in use");
    expect(tmux.killCalled).toBe(false);
    tmux.isAttached = false;
    writeState(makeState(handle));
    kill(handle, true);
    expect(tmux.killCalled).toBe(true);
  });

  it("keeps an agent that runs where this tmux cannot see it, and so does a start with its name", async () => {
    symlinkSync("/bin/bash", join(home, "claude"));
    const agent = spawn(join(home, "claude"), ["-c", "echo ready; read"], { stdio: ["pipe", "pipe", "ignore"] });
    try {
      await once(agent.stdout!, "data");
      const handle = `${testPrefix}-other-server`;
      const state = makeState(handle, { pid: agent.pid!, createdAt: new Date().toISOString() });
      writeState(state);
      tmux.aliveResult = () => false;

      expect(() => kill(handle)).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining(String(agent.pid)) }));
      reclaimRequestedHandleIfDead(handle);
      expect(readState(handle)).toEqual(state);

      // After a restart of the computer the pid can belong to another program, or to another agent.
      for (const other of [{ provider: "codex" }, { createdAt: "2026-01-01T00:00:00.000Z" }]) {
        writeState({ ...state, ...other });
        kill(handle);
        expect(readState(handle)).toBeNull();
      }
    } finally {
      agent.kill("SIGKILL");
    }
  });

  it("a zombie is no running agent", async () => {
    symlinkSync("/bin/bash", join(home, "claude"));
    // The shell becomes a program that does not reap its child.
    const parent = spawn("bash", ["-c", `"${home}/claude" -c exit & echo $!; exec sleep 30`], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const [pid] = await once(parent.stdout!, "data");
      await new Promise((resolve) => setTimeout(resolve, 400));
      const handle = `${testPrefix}-zombie`;
      writeState(makeState(handle, { pid: Number(pid), createdAt: new Date().toISOString() }));
      tmux.aliveResult = () => false;
      kill(handle);
      expect(readState(handle)).toBeNull();
    } finally {
      parent.kill("SIGKILL");
    }
  });

  it("kills live tmux session and deletes state", () => {
    const handle = `${testPrefix}-live`;
    writeState(makeState(handle));
    tmux.aliveResult = () => true;

    kill(handle);

    expect(tmux.killCalled).toBe(true);
    expect(readState(handle)).toBeNull();
  });

  it.each([[true, "stop a7d56152\n"], [false, ""]])("ends the background job of the conversation when no other session shows it: %s", (isAlone, calls) => {
    const handle = `${testPrefix}-job`;
    const jobSession = "a7d56152-0000-4000-8000-000000000002";
    writeFileSync(join(home, "calls"), "");
    if (!isAlone) writeState(makeState(`${testPrefix}-attached`, { sessionId: jobSession }));
    const bin = join(home, "bin");
    const claude = join(home, ".claude");
    for (const dir of [bin, join(claude, "sessions"), join(claude, "jobs", "a7d56152")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(bin, "claude"), `#!/bin/bash\necho "$@" >> "${home}/calls"\n`, { mode: 0o755 });
    writeFileSync(join(claude, "sessions", "12345.json"), JSON.stringify({ pid: 12345, sessionId: "sess-1", parkedJobId: "a7d56152" }));
    writeFileSync(join(claude, "jobs", "a7d56152", "state.json"), JSON.stringify({ resumeSessionId: jobSession, createdAt: "2026-12-24T02:00:00.000Z" }));
    vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
    writeState(makeState(handle));

    kill(handle);

    expect(readFileSync(join(home, "calls"), "utf-8")).toBe(calls);
    expect(readState(handle)).toBeNull();
  });

  it("deletes state only when tmux session is already dead", () => {
    const handle = `${testPrefix}-dead`;
    writeState(makeState(handle));
    tmux.aliveResult = () => false;

    kill(handle);

    expect(tmux.killCalled).toBe(false);
    expect(readState(handle)).toBeNull();
  });

  it("throws on tmux uncertainty and preserves state", () => {
    const handle = `${testPrefix}-uncertain`;
    writeState(makeState(handle));
    tmux.aliveResult = () => null;

    expect(() => kill(handle)).toThrow("Cannot determine tmux status");
    expect(tmux.killCalled).toBe(false);
    expect(readState(handle)).not.toBeNull();
  });

  it("throws when no state file and tmux confirms dead", () => {
    const handle = `${testPrefix}-dead`;
    tmux.aliveResult = () => false;

    expect(() => kill(handle)).toThrow(expect.objectContaining({ code: "NOT_FOUND", message: `Session "${handle}" not found` }));
  });

  it("kill --all skips uncertain sessions", () => {
    const handleA = `${testPrefix}-a`;
    const handleB = `${testPrefix}-b`;
    writeState(makeState(handleA));
    writeState(makeState(handleB));

    tmux.aliveResult = () => null;
    const origCwd = process.cwd;
    process.cwd = () => TEST_SESSION_PATH;
    try {
      killAll();
    } finally {
      process.cwd = origCwd;
    }

    expect(readState(handleA)).not.toBeNull();
    expect(readState(handleB)).not.toBeNull();
  });

  it("kill --all fails, and names each session that it did not kill", async () => {
    const [handleA, handleB] = [`${testPrefix}-a`, `${testPrefix}-b`];
    writeState(makeState(handleA));
    writeState(makeState(handleB));
    const origCwd = process.cwd;
    process.cwd = () => TEST_SESSION_PATH;
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      tmux.aliveResult = (handle) => (handle === handleA ? null : true);
      const failed = await handleAgent(["kill", "--all"], { json: true });
      expect(failed).toMatchObject({
        ok: false,
        code: "CONFLICT",
        message: expect.stringContaining(`${handleA}: Cannot determine tmux status`),
        details: { killed: [handleB], notKilled: [{ handle: handleA }] },
      });
      expect(stderr).not.toHaveBeenCalled(); // --json: one line on stderr

      tmux.aliveResult = () => true;
      expect(await handleAgent(["kill", "--all"], { json: false })).toMatchObject({
        ok: true, value: { text: `killed 1 session: ${handleA}\n` },
      });
      expect(await handleAgent(["kill", "--all"], { json: true })).toMatchObject({ ok: true, value: { killed: "all" } });
    } finally {
      stderr.mockRestore();
      process.cwd = origCwd;
    }
  });

  it("kill --all deletes state for dead sessions without killing", () => {
    const handle = `${testPrefix}-a`;
    writeState(makeState(handle));
    tmux.aliveResult = () => false;

    const origCwd = process.cwd;
    process.cwd = () => TEST_SESSION_PATH;
    try {
      killAll();
    } finally {
      process.cwd = origCwd;
    }

    expect(tmux.killCalled).toBe(false);
    expect(readState(handle)).toBeNull();
  });
});
