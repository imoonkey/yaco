import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ free: 0, start: vi.fn() }));
vi.mock("node:os", async (original) => ({ ...(await original<typeof import("node:os")>()), freemem: () => mock.free, totalmem: () => 100 }));
vi.mock("../../../src/lib/core/which.ts", () => ({ which: () => "/bin/claude" }));
vi.mock("../../../src/commands/agent/start.ts", () => ({ start: mock.start }));
vi.mock("../../../src/lib/core/agent/tmux.ts", async (original) => ({
  ...(await original<typeof import("../../../src/lib/core/agent/tmux.ts")>()), checkSessionAlive: () => false, hasSession: () => false,
}));

import { restore } from "../../../src/commands/agent/restore.ts";
import { ensureStateDir, readState, stateDir } from "../../../src/lib/core/agent/session-state.ts";

const lose = (lostAt: number) => {
  ensureStateDir();
  mkdirSync(join(stateDir(), ".lost"), { recursive: true });
  writeFileSync(join(stateDir(), ".lost", "id-1.json"), JSON.stringify({
    handle: "a", provider: "claude", sessionPath: process.cwd(), pid: 0, sessionId: "id-1", status: "idle", createdAt: new Date(lostAt - 1000).toISOString(),
    startFlags: [], permissionMode: "bypassPermissions", wasAlone: false, lostAt: new Date(lostAt).toISOString(),
  }));
};
beforeEach(() => mock.start.mockReset().mockReturnValue({ handle: "a", createdAt: "", status: "idle" }));

it.runIf(process.platform === "linux")("(e) starts nothing without memory, and shows the session as crashed after an hour", async () => {
  mock.free = 9;
  lose(Date.now() - 60_000);
  expect(await restore([], { auto: true })).toEqual([{ handle: "a", result: "waits", reason: "not enough memory is available" }]);
  expect(readState("a")).toBeNull();
  lose(Date.now() - 61 * 60_000);
  expect(await restore([], { auto: true })).toEqual([{ handle: "a", result: "not restored", reason: "not enough memory is available" }]);
  expect(readState("a")?.status).toBe("crashed");
  expect(mock.start).not.toHaveBeenCalled();
});

it("starts with memory", async () => {
  mock.free = 11;
  lose(Date.now() - 60_000);
  expect(await restore([], { auto: true })).toEqual([{ handle: "a", result: "restored" }]);
});
