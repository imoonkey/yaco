/** The directory arrives by rename with its owner file in it, so a lock never exists without an
 * owner. The file name is unique, so a late reclaim or release cannot hurt the next lock. A lock
 * of another host is never broken. -> See: doc/main/cli/task.md */

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { sleepSync } from "../sleep.ts";
import { uniqueName } from "../unique-name.ts";
import { DEFAULT_TASK_LOCK_TIMEOUT_MS } from "./model.ts";

export interface LockOwner {
  pid: number;
  hostname: string;
  startedAt: string;
  command: string;
  processStart?: string;
}

export interface AcquireOptions {
  timeoutMs?: number;
  pollMs?: number;
  command?: string;
  hostname?: string;
  pid?: number;
}

export interface LockHandle {
  release: () => void;
  path: string;
  owner: LockOwner;
}

function* lockAttempts(tasksPath: string, opts: AcquireOptions): Generator<number, LockHandle, void> {
  const lockPath = lockPathFor(tasksPath);
  mkdirSync(dirname(lockPath), { recursive: true });
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TASK_LOCK_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? 50;
  const pid = opts.pid ?? process.pid;
  const owner: LockOwner = {
    pid,
    hostname: opts.hostname ?? hostname(),
    startedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    command: opts.command ?? "yaco task",
    processStart: processStart(pid),
  };
  const deadline = Date.now() + timeoutMs;

  while (true) {
    let held = readOwnerFile(lockPath);
    if (held?.owner && canReclaim(held.owner, owner.hostname)) {
      rmSync(held.file, { force: true });
      held = null;
    }
    const file = held ? null : tryTake(tasksPath, owner);
    if (file) return makeHandle(lockPath, file, owner);
    if (Date.now() >= deadline) {
      const details: Record<string, unknown> = { lockPath };
      if (held?.owner) details["owner"] = held.owner;
      throw new CliError(
        ErrCode.LOCK,
        `failed to acquire ${lockPath} within ${timeoutMs}ms`,
        details,
      );
    }
    yield pollMs;
  }
}

export async function acquireLock(tasksPath: string, opts: AcquireOptions = {}): Promise<LockHandle> {
  const attempts = lockAttempts(tasksPath, opts);
  let step = attempts.next();
  while (!step.done) {
    await sleep(step.value);
    step = attempts.next();
  }
  return step.value;
}

export function withLockSync<T>(tasksPath: string, fn: () => T, opts: AcquireOptions = {}): T {
  const attempts = lockAttempts(tasksPath, opts);
  let step = attempts.next();
  while (!step.done) {
    sleepSync(step.value);
    step = attempts.next();
  }
  try {
    return fn();
  } finally {
    step.value.release();
  }
}

function makeHandle(lockPath: string, file: string, owner: LockOwner): LockHandle {
  return {
    path: lockPath,
    owner,
    release: () => {
      try {
        rmSync(file, { force: true });
        rmdirSync(lockPath);
      } catch {
        // The next owner is there already. A directory that stays empty is free.
      }
    },
  };
}

export async function withLock<T>(
  tasksPath: string,
  fn: () => T | Promise<T>,
  opts: AcquireOptions = {},
): Promise<T> {
  const handle = await acquireLock(tasksPath, opts);
  try {
    return await fn();
  } finally {
    handle.release();
  }
}

export function lockPathFor(tasksPath: string): string {
  return `${tasksPath}.lock.d`;
}

export interface LockStatus {
  held: boolean;
  owner?: LockOwner;
  ageMs?: number;
  sameHost?: boolean;
  pidAlive?: boolean;
  reclaimable?: boolean;
  notes?: string[];
}

export function describeLock(
  tasksPath: string,
  hostOverride?: string,
): LockStatus {
  const lockPath = lockPathFor(tasksPath);
  const held = readOwnerFile(lockPath);
  if (!held) return { held: false };

  const host = hostOverride ?? hostname();
  const owner = held.owner;
  let ageMs: number | undefined;
  try {
    const st = statSync(lockPath);
    ageMs = Date.now() - st.mtimeMs;
  } catch {
    ageMs = undefined;
  }
  if (!owner) {
    return {
      held: true,
      ageMs,
      notes: ["owner metadata missing or unreadable"],
    };
  }
  const sameHost = owner.hostname === host;
  const pidAlive = sameHost ? isOwnerAlive(owner) ?? undefined : undefined;
  const reclaimable = pidAlive === false;
  const notes: string[] = [];
  if (!sameHost) {
    notes.push(
      `cross-host lock from ${owner.hostname} (pid ${owner.pid}) — not auto-reclaimed`,
    );
  } else if (pidAlive === false) {
    notes.push(`local stale lock (pid ${owner.pid} is dead or was used again) — would be reclaimed on next acquire`);
  }
  return { held: true, owner, ageMs, sameHost, pidAlive, reclaimable, notes };
}

function tryTake(tasksPath: string, owner: LockOwner): string | null {
  const lockPath = lockPathFor(tasksPath);
  const id = uniqueName();
  const staged = lockPathFor(`${tasksPath}.${id}`);
  const name = `owner-${id}.json`;
  try {
    mkdirSync(staged);
    writeFileSync(join(staged, name), JSON.stringify(owner) + "\n", "utf-8");
    renameSync(staged, lockPath);
    return join(lockPath, name);
  } catch (err) {
    rmSync(staged, { recursive: true, force: true });
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTEMPTY" || code === "EEXIST") return null;
    throw new CliError(
      ErrCode.LOCK,
      `failed to create lock ${lockPath}: ${(err as Error).message}`,
    );
  }
}

/** null when the lock is free; `owner` is null when the file cannot be read. */
function readOwnerFile(lockPath: string): { file: string; owner: LockOwner | null } | null {
  let name: string | undefined;
  try {
    name = readdirSync(lockPath)[0];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new CliError(ErrCode.LOCK, `failed to read lock ${lockPath}: ${(err as Error).message}`);
  }
  if (name === undefined) return null;
  const file = join(lockPath, name);
  return { file, owner: parseOwner(file) };
}

function parseOwner(file: string): LockOwner | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<LockOwner>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.hostname === "string" &&
      typeof parsed.startedAt === "string" &&
      typeof parsed.command === "string"
    ) {
      return parsed as LockOwner;
    }
    return null;
  } catch {
    return null;
  }
}

function canReclaim(owner: LockOwner, currentHost: string): boolean {
  if (owner.hostname !== currentHost) return false;
  return isOwnerAlive(owner) === false;
}

/** A live PID can belong to a newer process: then its start time is different. */
export function isOwnerAlive({ pid, processStart: started }: Pick<LockOwner, "pid" | "processStart">): boolean | null {
  const alive = isPidAlive(pid);
  const current = alive && started ? processStart(pid) : undefined;
  return current !== undefined && current !== started ? false : alive;
}

/** Linux only: elsewhere it costs a child process, and the session state takes a lock at each
 * hook. */
export function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    // Field 22. The name of the command, field 2, can contain spaces and parentheses.
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

/** null = unknown. */
export function isPidAlive(pid: number): boolean | null {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true; // it exists, but is not ours
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

