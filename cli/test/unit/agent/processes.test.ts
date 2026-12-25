/** Linux reads /proc and macOS starts `ps`: both must give the same. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readAncestry, readProcesses } from "../../../src/lib/core/agent/processes.ts";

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
    const shared = [...proc!.values()].filter(({ pid }) => ps!.has(pid));
    expect(shared.length).toBeGreaterThan(ps!.size / 2);
  });
});

it("leaves out a process that does not run", () => {
  expect(readAncestry([0x7ffffff0, 0])).toEqual([]);
});
