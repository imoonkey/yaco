import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeState,
  readState,
  renameState,
  statePath,
  type SessionState,
} from "../src/lib/core/agent/session-state.ts";

function makeState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    handle: "old-name",
    provider: "claude",
    sessionPath: "/tmp/test-project",
    pid: 12345,
    sessionId: "",
    status: "idle",
    createdAt: "2026-03-21T10:00:00.000Z",
    ...overrides,
  };
}

const testPrefix = `test-rename-${process.pid}-${Date.now()}`;

describe("renameState", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "yaco-rename-"));
    vi.stubEnv("YACO_HOME", home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("renames state file and updates contents", () => {
    const oldHandle = `${testPrefix}-old`;
    const newHandle = `${testPrefix}-new`;
    writeState(makeState({ handle: oldHandle }));
    renameState(oldHandle, newHandle);

    expect(existsSync(statePath(oldHandle))).toBe(false);

    const state = readState(newHandle);
    expect(state?.handle).toBe(newHandle);
    expect(state?.provider).toBe("claude");
    expect(state?.pid).toBe(12345);
  });

  it("preserves all other fields", () => {
    const oldHandle = `${testPrefix}-old`;
    const newHandle = `${testPrefix}-new`;
    writeState(makeState({ handle: oldHandle, sessionId: "abc-123", status: "processing" }));
    renameState(oldHandle, newHandle);

    const state = readState(newHandle);
    expect(state?.sessionId).toBe("abc-123");
    expect(state?.status).toBe("processing");
    expect(state?.createdAt).toBe("2026-03-21T10:00:00.000Z");
  });

  it("throws if old handle state is missing", () => {
    expect(() => renameState(`${testPrefix}-ghost`, `${testPrefix}-new`)).toThrow(
      `State file for "${testPrefix}-ghost" not found`,
    );
  });
});
