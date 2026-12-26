/** What can end the tmux server, with the real tmux on a socket of its own. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, isTmuxAvailable } from "../../../src/lib/core/agent/tmux.ts";

// As the default socket, with the number of a user that does not exist.
const folder = `/tmp/tmux-9${process.pid}000000`;
let socket: string;
let root: string;
const run = (...args: string[]) => spawnSync("tmux", ["-S", socket, ...args], { encoding: "utf-8" });
const agent = (handle: string, more = "") => createSession(handle, `bash ${root}/agent-wrapper.sh ${more}`, root);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-server-stays-"));
  writeFileSync(join(root, "agent-wrapper.sh"), "exec sleep 300\n");
  mkdirSync(folder, { mode: 0o700 });
  use(join(folder, "default"));
});
afterEach(() => {
  run("kill-server");
  vi.unstubAllEnvs();
  for (const dir of [root, folder]) rmSync(dir, { recursive: true, force: true });
});
function use(path: string): void {
  socket = path;
  vi.stubEnv("TMUX", `${path},0,0`);
}

describe.skipIf(!isTmuxAvailable())("the tmux server", () => {
  it("gets focus events only from 3.8: an older one crashes when a client in focus loses its session", () => {
    agent("a");
    const [version, focus] = run("display-message", "-p", "#{version} #{focus-events}").stdout.trim().split(" ");
    expect(focus).toBe(parseFloat(version!) >= 3.8 ? "1" : "0");
  });
});
