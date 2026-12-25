/** Linux reads /proc and macOS starts `ps`: both must give the same. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { callingAgent } from "../../../src/lib/core/agent/whoami.ts";
import { readAncestry, readProcesses, type ProcessInfo } from "../../../src/lib/core/agent/processes.ts";

let child: ChildProcess | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  child?.kill("SIGKILL");
  child = undefined;
});

const reads = <T>(platforms: NodeJS.Platform[], read: () => T): T[] => platforms.map((platform) => {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform);
  return read();
});

describe.runIf(process.platform === "linux")("/proc and ps", () => {
  it("agree on the ancestors, with a name and arguments that are hard to read", async () => {
    child = spawn("bash", ["-c", 'exec -a "a ) (b" bash -c "echo; read x; :" "two  words" "line\nbreak" "" last'], { stdio: ["pipe", "pipe", "ignore"] });
    await once(child.stdout!, "data");
    const chain = (pid: number) => reads(["linux", "darwin"], () => {
      const byPid = new Map(readAncestry([pid]).map((found) => [found.pid, found]));
      const found = [];
      for (let next = byPid.get(pid); next; next = byPid.get(next.ppid)) found.push(next);
      return found;
    });
    const [proc, ps] = chain(child.pid!);
    expect(proc!.length).toBeGreaterThan(1);
    expect(proc!.map(({ args, ...rest }) => ({ ...rest, args: args!.trim() }))).toEqual(ps);
    expect(proc![0]!.args).toMatch(/^a \) \(b -c .* two {2}words line break {2}last$/);
  });

  it("agree on the name and the parent of each process that does not change meanwhile", () => {
    const byPid = () => new Map(readProcesses().map((found) => [found.pid, found]));
    const [before, ps, after] = reads(["linux", "darwin", "linux"], byPid);
    // The threads of the kernel, below pid 2, change their names all the time.
    const isStable = ({ pid, ppid, command }: ProcessInfo) =>
      ppid !== 2 && after!.get(pid)?.ppid === ppid && after!.get(pid)?.command === command;
    const stable = [...before!.values()].filter(isStable);
    expect(stable.map(({ pid }) => pid)).toContain(process.pid);
    expect(stable.map(({ pid }) => ps!.get(pid))).toEqual(stable);
  });
});

it("leaves out a process that does not run", () => {
  expect(readAncestry([0x7ffffff0, 0]).map(({ pid }) => pid)).not.toContain(0x7ffffff0);
});

it("does not know who calls when an ancestor cannot be read", () => {
  expect(callingAgent({ env: {}, states: [], currentPid: 0x7ffffff0 })).toBe("unknown");
  expect(callingAgent({ env: {}, states: [] })).toBeNull();
});
