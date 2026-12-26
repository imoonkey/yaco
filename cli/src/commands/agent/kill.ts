import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { agentWrapperPath } from "../../lib/core/paths/yaco-home.ts";
import { sleepSync } from "../../lib/core/sleep.ts";
import { claudeJobOf } from "../../lib/core/agent/claude-job.ts";
import { checkSessionAlive, getPanePid, isAttached, hasSession, isAgentRunning, isProcessAlive, killSession } from "../../lib/core/agent/tmux.ts";
import { withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import { deleteSession, hasEnded, isStateDamaged, listByPath, readState, stateMissing, readStates, sessionOwners } from "../../lib/core/agent/session-state.ts";
import { dropLost, endLost, readAllLost, withConversation } from "../../lib/core/agent/lost-sessions.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { removeKillSentinel, writeKillSentinel } from "../../lib/core/agent/kill-sentinel.ts";

function safeKillSession(state: SessionState): void {
  try {
    killSession(state.handle, state.pane);
  } catch (err) {
    const recheck = hasEnded(state) ? false : checkSessionAlive(state.handle);
    if (recheck === false) return;
    throw err; // still alive or uncertain — propagate
  }
}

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

/** A wrapper from before the installed one can delete at its end the state of its name, also that
 * of a new session. Null for a session with the installed wrapper. */
function oldWrapperPid(name: string, state: SessionState): number | null {
  const installed = statSync(agentWrapperPath(), { throwIfNoEntry: false });
  return installed && Date.parse(state.createdAt) < installed.mtimeMs ? getPanePid(name) : null;
}

/** `state` is from before the wait for the lock: a start or a rename can give its name to another
 * one meanwhile. */
function killOne(name: string, state: SessionState, ifUnused = false): void {
  // Under the lock of the conversation no restore can start it meanwhile.
  withConversation(state.sessionId, () => withSendLockSync(name, "yaco agent kill", () => {
    const present = readState(name);
    if (present?.createdAt !== state.createdAt) {
      throw new CliError(ErrCode.CONFLICT, `session "${name}" ended or was replaced`);
    }
    if (ifUnused && (present.status !== "idle" || present.userAt || isAttached(name))) {
      throw new CliError(ErrCode.CONFLICT, `session "${name}" is in use`);
    }
    // A pane without its agent is a shell of the user, and so is a session with the name of a
    // crashed agent.
    const alive = hasEnded(state) || state.status === "crashed" ? false : checkSessionAlive(name);
    if (alive === null) {
      throw new Error(`Cannot determine tmux status for "${name}" — state preserved`);
    }

    if (!alive && state.status !== "crashed" && !hasEnded(state) && isAgentRunning(state)) {
      throw new CliError(ErrCode.CONFLICT, `the agent of "${name}" runs (pid ${state.pid}), but this tmux server does not have it. Run the command without TMUX and TMUX_TMPDIR, or end that process first`);
    }

    const oldWrapper = alive ? oldWrapperPid(name, state) : null;
    // Before the kill: the record of the pane process goes when that process ends.
    const job = alive ? claudeJobOf(state) : null;

    // Before the kill, or the EXIT trap of the wrapper takes the end for a crash. Removed after it:
    // a sentinel that stays would hide a later crash.
    if (alive) writeKillSentinel(name, state.createdAt);
    try {
      if (alive) safeKillSession(state);
      const deadline = Date.now() + OLD_WRAPPER_WAIT_MS;
      while (isProcessAlive(oldWrapper) && Date.now() < deadline) sleepSync(20);
      // Before, or the end of the machine between the two leaves a loss; and after, because a reconcile
      // can move the state of a dead one until then.
      dropLost(state.sessionId);
      deleteSession(state);
      dropLost(state.sessionId);
      // Another session can show the same job.
      if (job && sessionOwners(readStates(), job.sessionId).length === 0) stopJob(job.id);
    } finally {
      removeKillSentinel(name);
    }
  }));
}

export interface KillAllResult {
  killed: string[];
  notKilled: { handle: string; error: string }[];
}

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

export function kill(name: string, ifUnused = false): void {
  validateName(name);
  const state = readState(name);
  if (state) return killOne(name, state, ifUnused);
  const lost = readAllLost().filter(({ handle }) => handle === name);
  if (lost.length > 0 && !ifUnused) {
    lost.forEach(({ sessionId }) => endLost(sessionId));
    const restored = readState(name);
    return restored && lost.some(({ sessionId }) => sessionId === restored.sessionId) ? killOne(name, restored) : undefined;
  }
  if (!isStateDamaged(name) && hasSession(name)) {
    throw new CliError(ErrCode.CONFLICT, `yaco has no agent in "${name}". To end the complete tmux session: tmux kill-session -t '=${name}'`);
  }
  throw stateMissing(name);
}
