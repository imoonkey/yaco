/** What can end the tmux server, with the real tmux on a socket of its own. */
import { execFileSync, spawnSync } from "node:child_process";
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
const isAlive = () => run("list-sessions").status === 0;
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
  it("has no word of its first session in its command line, which `pkill -f` reads", () => {
    agent("first-handle", "'fix the vite server'");
    const args = execFileSync("ps", ["-o", "args=", "-p", run("display-message", "-p", "#{pid}").stdout.trim()], { encoding: "utf-8" });
    expect(args).toContain("start-server");
    expect(args).not.toMatch(/first-handle|vite|agent-wrapper/);
  });

  it("ends with its last session, also when the first one could not start", () => {
    agent("a");
    run("kill-session", "-t", "=a");
    expect(isAlive()).toBe(false);
    expect(() => createSession("b", `'${"x".repeat(20_000)}'`, root)).toThrow(/at most 16 KB/);
    expect(isAlive()).toBe(false);
  });

  it("keeps an `exit-empty off` of the user", () => {
    run("start-server", ";", "set-option", "-s", "exit-empty", "off");
    agent("a");
    run("kill-session", "-t", "=a");
    expect(isAlive()).toBe(true);
  });

  it("gets focus events only from 3.8: an older one crashes when a client in focus loses its session", () => {
    agent("a");
    const [version, focus] = run("display-message", "-p", "#{version} #{focus-events}").stdout.trim().split(" ");
    expect(focus).toBe(parseFloat(version!) >= 3.8 ? "1" : "0");
  });
});
