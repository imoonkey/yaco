/** A session that nobody ended, but whose tmux server or machine went down. -> See:
 * `doc/main/cli/lifecycle.md#lost-sessions` */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { CliError, ErrCode } from "../errors.ts";
import { replaceFile } from "../replace-file.ts";
import { withLockSync } from "../task/lock.ts";
import { killSentinelMatches } from "./kill-sentinel.ts";
import type { SessionState } from "./model.ts";
import { isKeptByCleanup, readState, readStates, stateDir, statePath, withStateLock } from "./session-state.ts";
import { checkSessionAlive, confirmedDead, endedWithServer } from "./tmux.ts";
import { isStartupBlock } from "./startup-screen.ts";

const lostDir = (): string => join(stateDir(), ".lost");
const FILE_ID = /^[\w-]+$/;
const lostPath = (sessionId: string): string => join(lostDir(), `${sessionId}.json`);
export const restoreLockPath = (): string => join(lostDir(), ".restore");

export interface LostSession extends SessionState {
  lostAt: string;
}

export const isLost = (sessionId: string): boolean => FILE_ID.test(sessionId) && existsSync(lostPath(sessionId));

export function readLost(sessionId: string): LostSession | null {
  if (!isLost(sessionId)) return null;
  const path = lostPath(sessionId);
  try {
    const state = JSON.parse(readFileSync(path, "utf-8")) as SessionState;
    // The move changes only this time of the file.
    return { ...state, lostAt: state.lostAt ?? statSync(path).ctime.toISOString() };
  } catch (error) {
    console.error(`yaco: cannot read the lost session ${path}: ${(error as Error).message}`);
    return null;
  }
}

export function readAllLost(): LostSession[] {
  const names = existsSync(lostDir()) ? readdirSync(lostDir()).filter((name) => name.endsWith(".json")) : [];
  return names.flatMap((name) => readLost(name.slice(0, -".json".length)) ?? []);
}

export function dropLost(sessionId: string): void {
  if (isLost(sessionId)) rmSync(lostPath(sessionId), { force: true });
}

/** By a rename. A file that is there already is of a restore that did not finish: it knows the open
 * work, so it stays. */
export function moveToLost({ handle, createdAt, sessionId }: SessionState): void {
  withStateLock(handle, () => {
    if (readState(handle)?.createdAt !== createdAt) return;
    mkdirSync(lostDir(), { recursive: true, mode: 0o700 });
    if (isLost(sessionId)) rmSync(statePath(handle));
    else renameSync(statePath(handle), lostPath(sessionId));
  });
}

/** False: it is no lost session, so its state can go. Null: tmux does not tell. */
export function keepIfLost(state: SessionState): boolean | null {
  if (killSentinelMatches(state.handle, state.createdAt)) {
    dropLost(state.sessionId); // Of a restore that did not finish.
    return false;
  }
  if (state.pane !== undefined || isKeptByCleanup(state) || !FILE_ID.test(state.sessionId)) return false;
  const isOver = endedWithServer(state);
  if (isOver) moveToLost(state);
  return isOver;
}

export const isPastStartup = (state: SessionState): boolean =>
  state.status !== "starting" && !isStartupBlock(state) && state.blockReason !== "trust";

export const liveOwner = (sessionId: string): SessionState | undefined =>
  readStates().find((state) => state.sessionId === sessionId && state.status !== "crashed" && !confirmedDead(checkSessionAlive(state.handle), state));

/** While a session waits at its first screen, the lost file still knows its open work. */
export function dropIfBack(sessionId: string): void {
  if (!isLost(sessionId)) return;
  const owner = liveOwner(sessionId);
  if (owner && isPastStartup(owner)) dropLost(sessionId);
}

const KEPT_MS = 30 * 24 * 60 * 60_000;

export function cleanUpLost(): void {
  for (const { sessionId, lostAt } of readAllLost()) {
    if (Date.now() - Date.parse(lostAt) > KEPT_MS) dropLost(sessionId);
    else dropIfBack(sessionId);
  }
}

const CLAIM_TIMEOUT_MS = 15_000;

/** Take it before the send lock of a name. */
export const withConversation = <T>(sessionId: string, fn: () => T): T =>
  !FILE_ID.test(sessionId) ? fn() : withLockSync(lostPath(sessionId), fn, { timeoutMs: CLAIM_TIMEOUT_MS, command: "yaco agent restore" });

/** Null when somebody ended or started it meanwhile. */
function updateLost(session: LostSession): LostSession | null {
  if (readLost(session.sessionId)?.createdAt !== session.createdAt) return null;
  replaceFile(lostPath(session.sessionId), JSON.stringify(session));
  return session;
}

export const saveLost = (session: LostSession): LostSession | null => withConversation(session.sessionId, () => updateLost(session));

/** For somebody who ends a lost session. A restore that was first has made its state already. */
export const endLost = (sessionId: string): void => withConversation(sessionId, () => dropLost(sessionId));

/** `reserve` makes the state that `liveOwner` finds, so when a restore and another start open the same
 * conversation, one is refused, also just after the restore. */
export function claimConversation<T>(sessionId: string | undefined, restored: LostSession | undefined, reserve: () => T): T {
  if (!sessionId) return reserve();
  return withConversation(sessionId, () => {
    const owner = liveOwner(sessionId);
    if (owner && (restored || isLost(sessionId) || owner.restoredAt)) throw new CliError(ErrCode.CONFLICT, `session "${owner.handle}" has this conversation already`);
    // Before the start, which can take tmux or the machine down.
    if (restored && !updateLost(restored)) throw new CliError(ErrCode.CONFLICT, `somebody ended or started "${restored.handle}" meanwhile`);
    return reserve();
  });
}
