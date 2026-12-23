import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { checkSessionAlive, killSession } from "../../lib/core/agent/tmux.ts";
import { withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import { deleteSession, listByPath, readState } from "../../lib/core/agent/session-state.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { removeKillSentinel, writeKillSentinel } from "../../lib/core/agent/kill-sentinel.ts";

interface KillOptions {
  all?: boolean;
}

/** Try to kill a tmux session. On failure, re-check liveness:
 *  - If now dead, the session died between check and kill — continue.
 *  - If still uncertain, propagate the error. */
function safeKillSession(handle: string): void {
  try {
    killSession(handle);
  } catch (err) {
    const recheck = checkSessionAlive(handle);
    if (recheck === false) return; // died in the meantime — success
    throw err; // still alive or uncertain — propagate
  }
}

/** `state` is the session that the caller chose, before the wait for the lock: a start or
 *  a rename can give its name to another one meanwhile. */
function killOne(name: string, state: SessionState | null): void {
  withSendLockSync(name, "yaco agent kill", () => {
    if (readState(name)?.createdAt !== state?.createdAt) {
      throw new CliError(ErrCode.CONFLICT, `session "${name}" ended or was replaced`);
    }
    const alive = checkSessionAlive(name);
    if (alive === null) {
      throw new Error(`Cannot determine tmux status for "${name}" — state preserved`);
    }
    if (!alive && !state) throw new Error(`Session "${name}" not found`);

    // Drop the generation-scoped kill sentinel BEFORE SIGTERM so the wrapper's EXIT trap
    // classifies the (non-zero) signal exit as an intentional kill, not a crash. A
    // sentinel removed before the trap reads it is harmless: the state file is gone, so
    // the trap's mark-crashed no-ops. A leaked one would hide a future crash.
    if (alive && state) writeKillSentinel(name, state.createdAt);
    try {
      if (alive) safeKillSession(name);
      if (state) deleteSession(state);
    } finally {
      removeKillSentinel(name);
    }
  });
}

export function kill(name?: string, options: KillOptions = {}): void {
  if (options.all) {
    for (const session of listByPath(process.cwd())) {
      try {
        killOne(session.handle, session);
      } catch (error) {
        // Uncertain, busy or replaced: its state stays, and the others still go.
        console.error(`not killed: ${session.handle}: ${(error as Error).message}`);
      }
    }
    return;
  }
  if (!name) {
    throw new Error("Session name is required unless --all is set");
  }
  validateName(name);
  killOne(name, readState(name));
}
