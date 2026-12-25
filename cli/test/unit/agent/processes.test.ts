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

const both = <T>(read: () => T): T[] => ["linux", "darwin"].map((platform) => {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform as NodeJS.Platform);
  return read();
});

describe.runIf(process.platform === "linux")("/proc and ps", () => {
  it("agree on the ancestors, with a name and arguments that are hard to read", async () => {
    child = spawn("bash", ["-c", 'exec -a "a ) (b" bash -c "echo; read x; :" "two  words" "line\nbreak" "" last'], { stdio: ["pipe", "pipe", "ignore"] });
    await once(child.stdout!, "data");
    const chain = (pid: number) => both(() => {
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

  it("agree on the name and the parent of each process", () => {
    const [proc, ps] = both(() => new Map(readProcesses().map((found) => [found.pid, found])));
    expect(proc!.get(process.pid)).toEqual({ ...ps!.get(process.pid)! });
    const again = new Map(readProcesses().map((found) => [found.pid, found])); // The last platform is the one with `ps`.
    // The threads of the kernel, below pid 2, change their names all the time.
    const isStable = ({ pid, ppid, command }: ProcessInfo) => ppid !== 2 && again.get(pid)?.ppid === ppid && again.get(pid)?.command === command;
    const stable = [...ps!.values()].filter(isStable);
    expect(stable.length).toBeGreaterThan(ps!.size / 2);
    expect(stable.map(({ pid }) => proc!.get(pid)).filter((found) => found !== undefined)).toEqual(stable.filter(({ pid }) => proc!.has(pid)));
  });
});

it("leaves out a process that does not run", () => {
  expect(readAncestry([0x7ffffff0, 0])).toEqual([]);
});

it("does not know who calls when an ancestor cannot be read", () => {
  expect(callingAgent({ env: {}, states: [], currentPid: 0x7ffffff0 })).toBe("unknown");
  expect(callingAgent({ env: {}, states: [] })).toBeNull();
});
