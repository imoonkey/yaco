import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, statSync } from "fs";
import { join } from "path";
import { CliError, ErrCode } from "../errors.ts";
import { sessionsDir } from "../paths/yaco-home.ts";
import { runningToolsRoot } from "./live.ts";
import { deleteRunningTools, moveRunningTools } from "./live-store.ts";
import { isOwnerAlive, withLockSync } from "../task/lock.ts";
import type { SessionState } from "./model.ts";
import { isParentOf } from "./projection.ts";
import { deletePrompts, movePrompts } from "./prompt-store.ts";
import { promptsRoot } from "./prompts.ts";

export type { SessionState, SessionStatus } from "./model.ts";

// At each call, because a test changes the environment after the import.
function sessionsRoot(): string {
  return process.env["YACO_AGENT_SESSIONS_DIR"] || sessionsDir();
}

const STALE_THRESHOLD_MS = 5 * 60 * 1000;
const PROCESSING_RECHECK_MS = 15 * 1000;
const STATE_LOCK_TIMEOUT_MS = 2000;
const STATE_LOCK_POLL_MS = 5;

export function stateDir(): string {
  return sessionsRoot();
}

export function statePath(handle: string): string {
  return join(sessionsRoot(), `${handle}.json`);
}

export function ensureStateDir(): void {
  const dir = sessionsRoot();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

/** Call it under the state lock. */
export function writeState(state: SessionState): void {
  ensureStateDir();
  const path = statePath(state.handle);
  const tmpPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state));
  renameSync(tmpPath, path);
}

/** Never wait in `fn`. A caller that also needs the send lock takes that one first. */
export function withStateLock<T>(handle: string, fn: () => T): T {
  return withLockSync(join(sessionsRoot(), `.state-${handle}`), fn, {
    timeoutMs: STATE_LOCK_TIMEOUT_MS, pollMs: STATE_LOCK_POLL_MS, command: "yaco agent state",
  });
}

export function updateState(
  { handle, createdAt }: Pick<SessionState, "handle" | "createdAt">,
  change: (current: SessionState) => SessionState | null,
): SessionState | null {
  return withStateLock(handle, () => {
    const current = readState(handle);
    const next = current?.createdAt === createdAt ? change(current) : null;
    if (next) writeState(next);
    return next;
  });
}

export function readState(handle: string): SessionState | null {
  const path = statePath(handle);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as SessionState;
  } catch {
    return null;
  }
}

export const isStateDamaged = (handle: string): boolean => existsSync(statePath(handle)) && !readState(handle);

export function stateMissing(handle: string): CliError {
  const path = statePath(handle);
  return isStateDamaged(handle)
    ? new CliError(ErrCode.INVALID, `the state file of "${handle}" is damaged: ${path}. Its agent can still run: look at it with tmux attach -t '=${handle}', ` +
      `or end it with tmux kill-session -t '=${handle}'. Then delete that file`)
    : new CliError(ErrCode.NOT_FOUND, `Session "${handle}" not found`);
}

export const hasEnded = ({ pane, pid, processStart }: Pick<SessionState, "pane" | "pid" | "processStart">): boolean =>
  pane !== undefined && isOwnerAlive({ pid, processStart }) === false;

/** Call it under the state lock. */
export function deleteState(handle: string): void {
  const path = statePath(handle);
  if (existsSync(path)) unlinkSync(path);
  deleteRunningTools(handle);
  deletePrompts(handle);
  cleanupBreadcrumbs(handle);
}

const START_GRACE_MS = 10_000;

const isKeptByCleanup = ({ status, pid, createdAt }: SessionState) =>
  status === "crashed" || (pid === 0 && Date.now() - Date.parse(createdAt) < START_GRACE_MS);

/** Never deletes the state of a later session that took the name. */
export function deleteSession(
  { handle, createdAt }: Pick<SessionState, "handle" | "createdAt">,
  { cleanup = false } = {},
): void {
  withStateLock(handle, () => {
    const current = readState(handle);
    if (current && current.createdAt !== createdAt) return;
    if (cleanup && current && isKeptByCleanup(current)) return;
    deleteState(handle); // Also with no state file: the wrapper deletes only that one.
  });
}

export function exitReportPath(handle: string): string {
  return join(sessionsRoot(), `.exit-${handle}`);
}

export interface ExitReport {
  exitCode: number;
  output: string;
}

/** `createdAt` tells a report of an earlier session with the same name. A bad file is no report:
 * this enriches an error, so it must not raise one. */
export function readExitReport(handle: string, createdAt: string): ExitReport | null {
  let raw: string;
  try {
    raw = readFileSync(exitReportPath(handle), "utf-8");
  } catch {
    return null;
  }
  const [generation, code, ...rest] = raw.split("\n");
  if (generation !== createdAt) return null;
  if (!code || !/^-?\d+$/.test(code)) return null;
  return { exitCode: Number(code), output: rest.join("\n").trim() };
}

function cleanupBreadcrumbs(handle: string): void {
  const dir = sessionsRoot();
  try {
    unlinkSync(exitReportPath(handle));
  } catch { /* absent */ }
  try {
    for (const f of readdirSync(dir)) {
      if (!f.startsWith(".renamed-")) continue;
      const target = readFileSync(join(dir, f), "utf-8").trim();
      const isDeadEnd = f === `.renamed-${handle}` && !existsSync(statePath(target));
      if (target === handle || isDeadEnd) unlinkSync(join(dir, f));
    }
  } catch { /* best effort */ }
}

export function cleanupOrphans(): void {
  for (const root of [promptsRoot(), runningToolsRoot()]) {
    for (const handle of existsSync(root) ? readdirSync(root) : []) {
      withStateLock(handle, () => {
        if (existsSync(statePath(handle))) return;
        deletePrompts(handle);
        deleteRunningTools(handle);
      });
    }
  }
  const dir = sessionsRoot();
  if (!existsSync(dir)) return;
  try {
    for (const f of readdirSync(dir)) {
      if (f.startsWith(".exit-")) {
        if (!existsSync(statePath(f.slice(".exit-".length)))) unlinkSync(join(dir, f));
        continue;
      }
      if (!f.startsWith(".renamed-")) continue;
      const target = readFileSync(join(dir, f), "utf-8").trim();
      if (!existsSync(statePath(target))) unlinkSync(join(dir, f));
    }
  } catch { /* best effort */ }
}

function renamedTo(handle: string): string | null {
  try {
    return readFileSync(join(sessionsRoot(), `.renamed-${handle}`), "utf-8").trim() || null;
  } catch {
    return null;
  }
}

/** A renamed parent keeps its old handle in its environment. The visited set ends a cycle. */
export function resolveRenamedHandle(handle: string): string {
  let current = handle;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    if (existsSync(statePath(current))) return current;
    const next = renamedTo(current);
    if (!next || visited.has(next)) break;
    current = next;
  }
  return current;
}

export function followSession({ handle, createdAt }: Pick<SessionState, "handle" | "createdAt">): SessionState | null {
  const isSame = (state: SessionState | null) => state?.createdAt === createdAt;
  const held = readState(handle);
  if (isSame(held)) return held;
  const newName = renamedTo(handle);
  const moved = newName === null ? null : readState(newName);
  return isSame(moved) ? moved : null;
}

/** Call it under both state locks. */
export function renameState(
  oldHandle: string,
  newHandle: string,
  existingState?: SessionState,
): void {
  const state = existingState ?? readState(oldHandle);
  if (!state) throw new Error(`State file for "${oldHandle}" not found`);

  // The new file comes before the delete of the old one, or a GC in between leaves none.
  state.handle = newHandle;
  writeState(state);
  if (existsSync(exitReportPath(oldHandle))) renameSync(exitReportPath(oldHandle), exitReportPath(newHandle));
  moveRunningTools(oldHandle, newHandle);
  movePrompts(oldHandle, newHandle);

  // After A→B and now B→C, the breadcrumb of A must lead to C. Do this before the breadcrumbs of B
  // are deleted, or a child that knows only A loses its parent.
  ensureStateDir();
  const dir = sessionsRoot();
  try {
    for (const f of readdirSync(dir)) {
      if (!f.startsWith(".renamed-")) continue;
      if (f === `.renamed-${oldHandle}`) continue;
      const target = readFileSync(join(dir, f), "utf-8").trim();
      if (target === oldHandle) writeFileSync(join(dir, f), newHandle);
    }
    writeFileSync(join(dir, `.renamed-${oldHandle}`), newHandle);
  } catch { /* best effort */ }

  // Last, so that a reader without the lock finds the old file or the breadcrumb.
  const oldPath = statePath(oldHandle);
  if (existsSync(oldPath)) unlinkSync(oldPath);
}

export function rewriteChildParentSessions(
  oldHandle: string,
  newHandle: string,
): string[] {
  const rewritten: string[] = [];
  for (const handle of listStateHandles()) {
    const child = readState(handle);
    if (child?.parentSession !== oldHandle) continue;
    updateState(child, (state) => ({ ...state, parentSession: newHandle }));
    rewritten.push(handle);
  }
  return rewritten;
}

/** The conversation proves a parent that is started again, so its children follow a `/clear`. */
export function followParentSession(before: SessionState, { createdAt, sessionId }: SessionState): void {
  for (const child of readStates()) {
    if (isParentOf(before, child)) updateState(child, (state) => ({ ...state, parentCreatedAt: createdAt, parentSessionId: sessionId }));
  }
}

export function isStale(handle: string): boolean {
  const path = statePath(handle);
  if (!existsSync(path)) return false;
  try {
    const state = readState(handle);
    if (!state) return false;
    const threshold =
      state.status === "starting" ? STALE_THRESHOLD_MS
      : state.status === "processing" || state.status === "blocked" ? PROCESSING_RECHECK_MS
      : null;
    if (threshold === null) return false;
    const mtime = statSync(path).mtimeMs;
    return Date.now() - mtime > threshold;
  } catch {
    return false;
  }
}

/** By code unit, not `localeCompare`: the order must not depend on the locale. */
export function listStateHandles(): string[] {
  const dir = sessionsRoot();
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((f: string) => f.endsWith(".json"))
      .map((f: string) => f.slice(0, -5))
      .sort();
  } catch {
    return [];
  }
}

export function readStates(): SessionState[] {
  const states = new Map<string, SessionState>();
  for (const handle of listStateHandles()) {
    const state = readState(handle) ?? readState(resolveRenamedHandle(handle));
    if (state) states.set(state.handle, state);
  }
  return [...states.values()];
}

/** A crashed state keeps its id after the thread is resumed under another handle. */
export function sessionOwners(states: readonly SessionState[], sessionId: string): SessionState[] {
  return states
    .filter((state) => state.sessionId === sessionId && state.status !== "crashed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** /foo/bar must not match /foo/bar-old. */
export function listByPath(path: string): SessionState[] {
  const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
  const results: SessionState[] = [];
  for (const handle of listStateHandles()) {
    const state = readState(handle);
    if (!state) continue;
    if (state.sessionPath === normalized || state.sessionPath.startsWith(normalized + "/")) {
      results.push(state);
    }
  }
  return results;
}
