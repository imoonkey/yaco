/** The thread of a Codex process: only the log that it writes proves it. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProvider } from "../../../../src/lib/core/agent/providers/index.ts";

const idOf = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const threadOf = (pid: number) => getProvider("codex").sessionId.resolve(pid);

let dir: string;
let processes: ChildProcess[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codex-thread-"));
  processes = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  processes.forEach((process) => process.kill("SIGKILL"));
  rmSync(dir, { recursive: true, force: true });
});

/** A process that writes these files, and reads `others`. */
async function hold(names: string[], others: string[] = []): Promise<number> {
  const files = [...names.map((name) => [join(dir, name), "a"]), ...others.map((name) => [join(dir, name), "r"])];
  files.forEach(([path]) => writeFileSync(path!, ""));
  const child = spawn(process.execPath, ["-e", `${JSON.stringify(files)}.forEach((file) => fs.openSync(...file)); console.log("open"); setInterval(() => {}, 1e6)`]);
  processes.push(child);
  await new Promise((done) => child.stdout.once("data", done));
  return child.pid!;
}
const rollout = (n: number, suffix = "") => `rollout-2026-06-01T10-00-00-${idOf(n)}${suffix}.jsonl`;

it("tells sessions of one moment and one folder apart", async () => {
  const pids = await Promise.all([1, 2, 3].map((n) => hold([rollout(n), "history.jsonl"], [rollout(n + 3)])));
  expect(pids.map(threadOf)).toEqual([1, 2, 3].map(idOf));
});

it("knows nothing from a log that the process only reads, or from those of two threads", async () => {
  expect(threadOf(await hold(["history.jsonl", "rollout-x.jsonl"], [rollout(1)]))).toBeNull();
  expect(threadOf(await hold([rollout(1), rollout(2)]))).toBeNull();
  expect(threadOf(await hold([rollout(3), rollout(3, "_segment")]))).toBe(idOf(3));
  expect(threadOf(0)).toBeNull();
  expect(threadOf(999_999_999)).toBeNull();
});

it("finds the lsof of a Mac that is not in the PATH of a service", () => {
  writeFileSync(join(dir, "lsof"), `#!/bin/sh\ncase "$PATH" in *:/usr/sbin) printf 'ar\\nn/a/${rollout(1)}\\naw\\nn/b c/${rollout(2)}\\n';; esac\n`, { mode: 0o755 });
  vi.stubEnv("PATH", dir);
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  expect(threadOf(process.pid)).toBe(idOf(2));
});
