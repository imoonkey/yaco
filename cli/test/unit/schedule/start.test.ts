/** The start of a run, with a stub `yaco` that is slow or fails. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

vi.mock("../../../src/lib/core/agent/tmux.ts", () => ({ hasSession: () => false }));

import { startSession } from "../../../src/lib/core/schedule/start.ts";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "yaco-schedule-start-"));
  mkdirSync(join(dir, "sessions"));
  vi.stubEnv("YACO_HOME", dir);
  vi.stubEnv("YACO_PATH", join(dir, "yaco"));
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", "");
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { rmSync(join(dir, "sessions"), { recursive: true }); mkdirSync(join(dir, "sessions")); });

const stub = (body: string) => {
  writeFileSync(join(dir, "yaco"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, "yaco"), 0o755);
};
const state = (pid: number) => JSON.stringify({ handle: "a", createdAt: "now", status: "starting", pid });
const run = (timeoutMs?: number) => startSession("codex", "a", dir, "look", undefined, timeoutMs);

it("returns the session when it has a process", async () => {
  stub(`echo '${state(7)}' > '${dir}/sessions/a.json'; sleep 1`);
  expect(await run()).toMatchObject({ handle: "a", pid: 7 });
});

it("waits until an old conversation is open, or cannot open", async () => {
  const resume = () => startSession("codex", "a", dir, "look", "id-1");
  stub(`echo "$@" > '${dir}/args'; echo '${state(7)}' > '${dir}/sessions/a.json'; sleep 0.5; rm '${dir}/sessions/a.json'; echo '{"error":{"message":"no conversation"}}' >&2; exit 1`);
  await expect(resume()).rejects.toThrow(/^no conversation$/);
  expect(readFileSync(join(dir, "args"), "utf-8").trim()).toBe("agent start codex --resume id-1 look -n a --json");
  stub(`echo '${state(7)}' > '${dir}/sessions/a.json'; sleep 0.5; echo '${state(7).replace("starting", "processing")}' > '${dir}/sessions/a.json'; sleep 1`);
  expect(await resume()).toMatchObject({ handle: "a", status: "processing" });
});

it("gives the message of an error envelope", async () => {
  stub(`echo '{"ok":false,"error":{"code":"ENV","message":"codex not found"}}' >&2; exit 3`);
  await expect(run()).rejects.toThrow(/^codex not found$/);
});

it("keeps a session that is there but slow", async () => {
  stub(`echo '${state(0)}' > '${dir}/sessions/a.json'; sleep 2`);
  expect(await run(500)).toMatchObject({ handle: "a", createdAt: "now" });
});

it("follows a session that gets a new name before it has a process", async () => {
  stub(`cd '${dir}/sessions'; echo '${state(0)}' > a.json; sleep 0.6; echo b > .renamed-a; echo '${state(7).replace('"a"', '"b"')}' > b.json; rm a.json; sleep 1`);
  expect(await run()).toMatchObject({ handle: "b", pid: 7 });
});

it("gives the error of a start that fails just before the limit", async () => {
  stub(`sleep 0.1; echo '{"ok":false,"error":{"code":"ENV","message":"late failure"}}' >&2; exit 3`);
  await expect(run(10)).rejects.toThrow(/^late failure$/);
});

it("stops a start that has no session at the limit", async () => {
  stub(`sleep 1; touch '${dir}/late'`);
  await expect(run(300)).rejects.toThrow("timeout");
  await sleep(1200);
  expect(existsSync(join(dir, "late"))).toBe(false);
});
