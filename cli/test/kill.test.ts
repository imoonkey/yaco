import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeState,
  readState,
  listByPath,
  type SessionState,
} from "../src/lib/core/agent/session-state.ts";
import { handleAgent } from "../src/commands/agent/index.ts";
import { kill, killAll } from "../src/commands/agent/kill.ts";

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

// `vi.mock` is hoisted above every import, so the state its factory closes
// over has to be hoisted with it.
const tmux = vi.hoisted(() => ({ aliveResult: (() => true) as (handle: string) => boolean | null, killCalled: false }));

vi.mock("../src/lib/core/agent/tmux.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/core/agent/tmux.ts")>()),
  checkSessionAlive: (handle: string) => tmux.aliveResult(handle),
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

// kill --all uses listByPath(process.cwd()). We use a test sessionPath
// so real sessions are never affected. Helper lists test sessions only.
function testSessionHandles(): string[] {
  return listByPath(TEST_SESSION_PATH).map(s => s.handle);
}

describe("kill", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "yaco-kill-"));
    vi.stubEnv("YACO_HOME", home);
    tmux.aliveResult = () => true;
    tmux.killCalled = false;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("kills live tmux session and deletes state", () => {
    const handle = `${testPrefix}-live`;
    writeState(makeState(handle));
    tmux.aliveResult = () => true;

    kill(handle);

    expect(tmux.killCalled).toBe(true);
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

    expect(() => kill(handle)).toThrow(`Session "${handle}" not found`);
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
