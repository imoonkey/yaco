/** What can end the tmux server, with the real tmux on a socket of its own. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, isTmuxAvailable } from "../../../src/lib/core/agent/tmux.ts";
import { KILL_SERVER, START_SERVER } from "../../../src/lib/core/agent/tmux-escape.ts";

// As the default socket, with the number of a user that does not exist.
const folder = `/tmp/tmux-9${process.pid}000000`;
let socket: string;
let root: string;
const run = (...args: string[]) => spawnSync("tmux", ["-S", socket, ...args], { encoding: "utf-8" });
const isAlive = () => run("list-sessions").status === 0;
const agent = (handle: string, more = "job") => createSession(handle, `bash "${root}/agent-wrapper.sh" ${more}`, root);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco server stays-"));
  writeFileSync(join(root, "agent-wrapper.sh"), "exec sleep 300\n");
  mkdirSync(folder, { mode: 0o700 });
  use(join(folder, "default"));
});
afterEach(() => {
  run(KILL_SERVER);
  run("kill-server");
  vi.unstubAllEnvs();
  for (const dir of [root, folder]) rmSync(dir, { recursive: true, force: true });
});
function use(path: string): void {
  socket = path;
  vi.stubEnv("TMUX", `${path},0,0`);
}

describe.skipIf(!isTmuxAvailable())("the tmux server", () => {
  it.each(["kill-server", "kill-serve", "kill-serv", "kill-ser"])("refuses %s while an agent runs on it, and says how to end it", (command) => {
    agent("a");
    const { status, stdout } = run(command);
    expect([status, isAlive()]).toEqual([1, true]);
    expect(stdout).toContain(`tmux ${KILL_SERVER}`);
    expect(run(KILL_SERVER).status).toBe(0);
    expect(isAlive()).toBe(false);
  });

  it.each(["split-window", "new-window"])("refuses it also when a pane beside the agent is the active one (%s)", (command) => {
    agent("a");
    expect(run(command, "-t", "=a:", "sleep 300").status).toBe(0);
    expect([run("kill-server").status, isAlive()]).toEqual([1, true]);
  });

  it("ends as before when no agent is left on it", () => {
    agent("a");
    run("new-session", "-d", "-s", "mine", "sleep 300");
    run("kill-session", "-t", "=a");
    expect([run("kill-server").status, isAlive()]).toEqual([0, false]);
  });

  it("ends as before on another socket", () => {
    use(join(root, "s"));
    agent("a");
    expect([run("kill-server").status, isAlive()]).toEqual([0, false]);
  });

  it("has no word of its first session in its command line, which `pkill -f` reads", () => {
    agent("first-handle", "'fix the vite server'");
    const args = execFileSync("ps", ["-o", "args=", "-p", run("display-message", "-p", "#{pid}").stdout.trim()], { encoding: "utf-8" });
    expect(args).toContain("start-server");
    expect(args).not.toMatch(/first-handle|vite|agent-wrapper/);
  });

  const endsWithItsLastSession = () => {
    run("kill-session", "-t", "=a");
    return !isAlive();
  };
  it("ends with its last session, also after a start that did not come to its session", () => {
    agent("a");
    expect(endsWithItsLastSession()).toBe(true);
    run(...START_SERVER);
    agent("a");
    expect(endsWithItsLastSession()).toBe(true);
  });

  it("stays for a second start when the session of the first one is refused", () => {
    expect(() => createSession("b", `'${"x".repeat(20_000)}'`, root)).toThrow(/at most 16 KB/);
    expect(isAlive()).toBe(true);
    agent("a");
    expect(endsWithItsLastSession()).toBe(true);
  });

  it("keeps the `exit-empty` of the user, also one that comes later", () => {
    run("start-server", ";", "set-option", "-s", "exit-empty", "off");
    agent("a");
    expect(endsWithItsLastSession()).toBe(false);
    run("set-option", "-s", "exit-empty", "on", ";", "new-session", "-d", "-s", "a", "sleep 300");
    run(...START_SERVER);
    agent("b");
    run("kill-session", "-t", "=b");
    expect(endsWithItsLastSession()).toBe(true);
  });

  it("gets focus events only from 3.8: an older one crashes when a client in focus loses its session", () => {
    agent("a");
    const [major, minor, focus] = run("display-message", "-p", "#{version} #{focus-events}").stdout.match(/\d+/g)!.map(Number);
    expect(focus).toBe(major! > 3 || minor! >= 8 ? 1 : 0);
  });
});
