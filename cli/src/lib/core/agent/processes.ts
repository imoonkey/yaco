import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The name of the program, without its folder. */
  command: string;
}

export interface ProcessArgs {
  pid: number;
  ppid: number;
  args?: string;
}

const hasProc = (): boolean => process.platform === "linux";

function ps(...columns: string[]): string[][] {
  try {
    // -ww: without it `ps` cuts the args at $COLUMNS, and an app-server is not recognized.
    const output = execFileSync("ps", ["-ww", "-eo", columns.map((column) => `${column}=`).join(",")], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      maxBuffer: 64 * 1024 * 1024, // args make this output large
    });
    return output.split("\n").flatMap((line) => {
      const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
      return match ? [match.slice(1)] : [];
    });
  } catch {
    return [];
  }
}

function readProc(pid: number): ProcessInfo | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const end = stat.lastIndexOf(")"); // The name can contain spaces and parentheses.
    return { pid, ppid: Number(stat.slice(end + 2).split(" ")[1]), command: stat.slice(stat.indexOf("(") + 1, end) };
  } catch {
    return null; // It ended, or it is hidden.
  }
}

function readArgs(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf-8").replace(/[\x00-\x1f\x7f]/g, " ").trimEnd();
  } catch {
    return "";
  }
}

/** The files that a process has open for writing. Empty when they cannot be read. */
export const writtenFiles = (pid: number): string[] => findWrittenFiles(pid) ?? [];

/** Null when `lsof` gave no answer in time. */
export function findWrittenFiles(pid: number): string[] | null {
  try {
    if (!hasProc()) {
      // macOS has it in `/usr/sbin`, which the PATH of a service does not have. The options keep it from
      // a wait for a dead network mount and for names of hosts and ports.
      const output = execFileSync("lsof", ["-b", "-w", "-n", "-P", "-p", String(pid), "-Fan"], {
        encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, env: { ...process.env, PATH: `${process.env.PATH ?? ""}:/usr/sbin` },
      });
      return [...output.matchAll(/^a[wu]\nn(.*)$/gm)].map(([, path]) => path!);
    }
    const dir = `/proc/${pid}/fd`;
    return readdirSync(dir).flatMap((fd) => {
      try {
        return lstatSync(`${dir}/${fd}`).mode & 0o200 ? readlinkSync(`${dir}/${fd}`) : [];
      } catch {
        return []; // Closed since the list was read.
      }
    });
  } catch (error) {
    return (error as { code?: string }).code === "ETIMEDOUT" ? null : [];
  }
}

export function readProcesses(): ProcessInfo[] {
  if (!hasProc()) return ps("pid", "ppid", "comm").map(([pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command: command! }));
  return readdirSync("/proc").flatMap((name) => (/^\d+$/.test(name) ? readProc(Number(name)) ?? [] : []));
}

/** At least `pids` and all their ancestors. One that cannot be read is absent. */
export function readAncestry(pids: readonly number[]): ProcessArgs[] {
  if (!hasProc()) return ps("pid", "ppid", "args").map(([pid, ppid, args]) => ({ pid: Number(pid), ppid: Number(ppid), args }));
  const found = new Map<number, ProcessArgs>();
  for (const first of pids) {
    for (let pid = first; pid > 0 && !found.has(pid);) {
      const process = readProc(pid);
      if (!process) break;
      found.set(pid, { pid, ppid: process.ppid, args: readArgs(pid) });
      pid = process.ppid;
    }
  }
  return [...found.values()];
}
