/** Only a sure "no" of tmux lets yaco delete the state of a session. A fake tmux gives the answers. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSessionAlive, hasSession, snapshotTmuxProbe } from "../../../src/lib/core/agent/tmux.ts";

let dir: string;
const answer = (exitCode: number, output = "") =>
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\necho "$@" >> "${dir}/calls"\nprintf '%s' '${output}'\nexit ${exitCode}\n`, { mode: 0o755 });
const seen = () => [checkSessionAlive("worker"), hasSession("worker"), snapshotTmuxProbe().alive("worker")];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmux-uncertain-"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("YACO_AGENT_SESSIONS_DIR", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("is there", () => {
  vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`);
  answer(0, "worker:%1:42:1:title");
  expect(seen()).toEqual([true, true, true]);
  expect(readFileSync(join(dir, "calls"), "utf-8")).toContain("has-session -t =worker:\n");
});

it("is not there when tmux says so with status 1", () => {
  vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`);
  answer(1);
  expect(seen()).toEqual([false, false, false]);
});

it.each([2, 127])("is not known after status %i", (code) => {
  vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`);
  answer(code);
  expect(seen()).toEqual([null, false, null]);
});

it("is not known without tmux", () => {
  expect(seen()).toEqual([null, false, null]);
});
