/** Tasks-file lock — a `<tasks-file>.lock.d` directory that holds one owner file.
 *
 *  The name of the owner file is unique for each acquisition, and the directory
 *  arrives by rename with that file in it. Three properties follow:
 *    - a rename succeeds only over a missing or an empty directory, so one of
 *      many writers gets the lock, and it never exists without its owner;
 *    - to reclaim a lock is to delete the owner file that was read. A writer that
 *      is late finds that name gone, and cannot hurt the lock that replaced it;
 *    - a release deletes only the file of its own owner.
 *
 *  A local stale lock (same hostname, dead PID) is reclaimed silently. Cross-host
 *  locks are NEVER auto-broken — manual `rm -rf <tasks-file>.lock.d` is the
 *  escape hatch.
 */

import { randomUUID } from "node:crypto";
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
import { DEFAULT_TASK_LOCK_TIMEOUT_MS } from "./model.ts";

export interface LockOwner {
  pid: number;
  hostname: string;
  startedAt: string;
  command: string;
}

export interface AcquireOptions {
  timeoutMs?: number;
  pollMs?: number;
  command?: string;
  /** Override hostname for testing — defaults to os.hostname(). */
  hostname?: string;
  /** Override pid for testing — defaults to process.pid. */
  pid?: number;
}

export interface LockHandle {
  release: () => void;
  path: string;
  owner: LockOwner;
}

/** Acquire the lock for `tasksPath`: yields the time to wait before each next
 *  attempt and returns once the lock dir is owned by this process; throws
 *  CliError(LOCK, ...) if the timeout expires while another live owner holds it. */
function* lockAttempts(tasksPath: string, opts: AcquireOptions): Generator<number, LockHandle, void> {
  const lockPath = lockPathFor(tasksPath);
  // The tasks-file dir is also the lock-file dir — make sure it exists so
  // the very first mutation on a fresh repo can succeed.
  mkdirSync(dirname(lockPath), { recursive: true });
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TASK_LOCK_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? 50;
  const owner: LockOwner = {
    pid: opts.pid ?? process.pid,
    hostname: opts.hostname ?? hostname(),
    startedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    command: opts.command ?? "yaco task",
  };
  const deadline = Date.now() + timeoutMs;

  // First attempt is immediate; subsequent attempts back off by pollMs.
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

/** `withLock` for a caller that is synchronous from start to end. */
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

/** Sync-friendly release: delete the owner file `file`, then the empty directory.
 *  Safe to call twice. */
function makeHandle(lockPath: string, file: string, owner: LockOwner): LockHandle {
  let released = false;
  return {
    path: lockPath,
    owner,
    release: () => {
      if (released) return;
      released = true;
      try {
        rmSync(file, { force: true });
        rmdirSync(lockPath);
      } catch {
        // The next owner is there already. A directory that stays empty is free.
      }
    },
  };
}

/** Run `fn` while holding the lock; release in `finally`. */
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

/** Inspect the lock dir without taking it. Returns null if no lock,
 *  or a description used by `yaco task validate` for stale-lock surfacing. */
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
  const aliveResult = sameHost ? isPidAlive(owner.pid) : undefined;
  const pidAlive: boolean | undefined =
    aliveResult === null ? undefined : aliveResult;
  const reclaimable = sameHost && pidAlive === false;
  const notes: string[] = [];
  if (!sameHost) {
    notes.push(
      `cross-host lock from ${owner.hostname} (pid ${owner.pid}) — not auto-reclaimed`,
    );
  } else if (pidAlive === false) {
    notes.push(`local stale lock (pid ${owner.pid} dead) — would be reclaimed on next acquire`);
  }
  return { held: true, owner, ageMs, sameHost, pidAlive, reclaimable, notes };
}

// ----- internals --------------------------------------------------------

/** Take a free lock: the path of the new owner file, or null when another writer
 *  was faster. */
function tryTake(tasksPath: string, owner: LockOwner): string | null {
  const lockPath = lockPathFor(tasksPath);
  const id = randomUUID();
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

/** The owner file in the lock directory, or null when the lock is free: the
 *  directory is missing or empty. `owner` is null when the file cannot be read. */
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
  return isPidAlive(owner.pid) === false;
}

/** True if pid exists, false if known-dead, null if unknown (permission). */
export function isPidAlive(pid: number): boolean | null {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true; // can't signal, but it does exist
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

