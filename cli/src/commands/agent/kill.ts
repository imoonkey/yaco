import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { agentWrapperPath } from "../../lib/core/paths/yaco-home.ts";
import { sleepSync } from "../../lib/core/sleep.ts";
import { claudeJobOf } from "../../lib/core/agent/claude-job.ts";
import { checkSessionAlive, getPanePid, hasSession, isProcessAlive, killSession } from "../../lib/core/agent/tmux.ts";
import { withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import { deleteSession, hasEnded, listByPath, readState, readStates, sessionOwners } from "../../lib/core/agent/session-state.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { removeKillSentinel, writeKillSentinel } from "../../lib/core/agent/kill-sentinel.ts";

/** Try to end the agent. On failure, re-check liveness:
 *  - If now dead, the session died between check and kill — continue.
 *  - If still uncertain, propagate the error. */
function safeKillSession(state: SessionState): void {
  try {
    killSession(state.handle, state.pane);
  } catch (err) {
    const recheck = hasEnded(state) ? false : checkSessionAlive(state.handle);
    if (recheck === false) return; // died in the meantime — success
    throw err; // still alive or uncertain — propagate
  }
}

/** With the wait for an old wrapper, less than the 5 s that the app server gives to a kill. */
const STOP_JOB_TIMEOUT_MS = 1500;

/** The daemon of Claude goes on with a job when its pane is gone. */
function stopJob(id: string): void {
  try {
    execFileSync("claude", ["stop", id], { stdio: "ignore", timeout: STOP_JOB_TIMEOUT_MS });
  } catch (error) {
    console.error(`yaco: the background job ${id} of Claude can still run (claude stop ${id}): ${(error as Error).message}`);
  }
}

const OLD_WRAPPER_WAIT_MS = 3000;

/** The wrapper process of a session that started before the installed wrapper was written.
 *  At its end such a wrapper can delete the state of its name, also that of a new session.
 *  Null for a session with the installed wrapper, which deletes only its own state. */
function oldWrapperPid(name: string, state: SessionState): number | null {
  const installed = statSync(agentWrapperPath(), { throwIfNoEntry: false });
  return installed && Date.parse(state.createdAt) < installed.mtimeMs ? getPanePid(name) : null;
}

/** `state` is the session that the caller chose, before the wait for the lock: a start or
 *  a rename can give its name to another one meanwhile. */
function killOne(name: string, state: SessionState): void {
  withSendLockSync(name, "yaco agent kill", () => {
    if (readState(name)?.createdAt !== state.createdAt) {
      throw new CliError(ErrCode.CONFLICT, `session "${name}" ended or was replaced`);
    }
    // A pane without its agent is a shell of the user, and so is a session with the name of a
    // crashed agent: the one of the agent ended with it.
    const alive = hasEnded(state) || state.status === "crashed" ? false : checkSessionAlive(name);
    if (alive === null) {
      throw new Error(`Cannot determine tmux status for "${name}" — state preserved`);
    }

    const oldWrapper = alive ? oldWrapperPid(name, state) : null;
    // The record of the pane process goes when that process ends.
    const job = alive ? claudeJobOf(state) : null;

    // Drop the generation-scoped kill sentinel BEFORE SIGTERM so the wrapper's EXIT trap
    // classifies the (non-zero) signal exit as an intentional kill, not a crash. A
    // sentinel removed before the trap reads it is harmless: the state file is gone, so
    // the trap's mark-crashed no-ops. A leaked one would hide a future crash.
    if (alive) writeKillSentinel(name, state.createdAt);
    try {
      if (alive) safeKillSession(state);
      const deadline = Date.now() + OLD_WRAPPER_WAIT_MS;
      while (isProcessAlive(oldWrapper) && Date.now() < deadline) sleepSync(20);
      deleteSession(state);
      // Another session can show the same job.
      if (job && sessionOwners(readStates(), job.sessionId).length === 0) stopJob(job.id);
    } finally {
      removeKillSentinel(name);
    }
  });
}

export interface KillAllResult {
  killed: string[];
  /** Uncertain, busy or replaced: the state of these stays. */
  notKilled: { handle: string; error: string }[];
}

/** Kill the sessions with their folder at or below the current one. */
export function killAll(): KillAllResult {
  const result: KillAllResult = { killed: [], notKilled: [] };
  for (const session of listByPath(process.cwd())) {
    try {
      killOne(session.handle, session);
      result.killed.push(session.handle);
    } catch (error) {
      result.notKilled.push({ handle: session.handle, error: (error as Error).message });
    }
  }
  return result;
}

export function kill(name: string): void {
  validateName(name);
  const state = readState(name);
  if (state) return killOne(name, state);
  // Its agent can have ended, and the rest of the session is of the user.
  if (hasSession(name)) {
    throw new CliError(ErrCode.CONFLICT, `yaco has no agent in "${name}". To end the complete tmux session: tmux kill-session -t '=${name}'`);
  }
  throw new CliError(ErrCode.NOT_FOUND, `Session "${name}" not found`);
}
