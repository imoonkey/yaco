import { sendKeysWhenInputEmpty, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { hasSession, renameSession } from "../../lib/core/agent/tmux.ts";
import { getProvider, hasProvider } from "../../lib/core/agent/providers/index.ts";
import {
  readState,
  renameState,
  rewriteChildParentSessions,
} from "../../lib/core/agent/session-state.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { resolveTasksPathForSessionPath } from "../../lib/core/task/index.ts";
import { rewriteTaskAgentHandle } from "../../lib/core/task/link.ts";
import { taskLockTimeoutMs } from "../task/lock-timeout.ts";

/** Outcome of `yaco agent rename`. The session-state/tmux rename is
 *  authoritative; the reference rewrites below are best-effort and never abort
 *  it. Failures surface as `warnings` instead of throwing. */
export interface RenameOutcome {
  /** Handles of child sessions whose `parentSession` was re-pointed. */
  childSessions: string[];
  /** Ids of tasks whose `agents` link was rewritten. */
  tasks: string[];
  /** Best-effort rewrite failures (skipped task store, lock errors, ...). */
  warnings: string[];
}

function renameSessionAndState(oldName: string, newName: string): SessionState {
  const state = readState(oldName);
  if (!state) {
    throw new Error(`Session "${oldName}" not found`);
  }
  if (readState(newName)) {
    throw new Error(`Session "${newName}" already exists`);
  }
  if (hasSession(oldName)) {
    renameSession(oldName, newName);
  }
  // Pass the state that was read before: GC can delete the old file once the tmux
  // rename makes the old name stale.
  renameState(oldName, newName, state);
  return state;
}

export async function rename(oldName: string, newName: string): Promise<RenameOutcome> {
  validateName(oldName);
  validateName(newName);

  // Under the send lock: a send that fails takes its `processing` hint back under the
  // old name, so the state must not move in between.
  const state = await withSendLock(oldName, "yaco agent rename", () => renameSessionAndState(oldName, newName));

  // Best-effort: send the adapter's in-TUI rename inputs so the agent updates
  // its internal title. Providers without native rename return no inputs.
  if (hasSession(newName) && hasProvider(state.provider)) {
    for (const input of getProvider(state.provider).command.renameInputs(newName)) {
      sendKeysWhenInputEmpty(state, input);
    }
  }

  // Reference rewrites are best-effort AFTER the authoritative rename above:
  // a failure here must not undo a successful session rename. Handles are
  // stored in task `agents` links and in child `parentSession` lineage, so
  // both must be re-pointed from oldName to newName.
  const warnings: string[] = [];

  let childSessions: string[] = [];
  try {
    childSessions = rewriteChildParentSessions(oldName, newName);
  } catch (err) {
    warnings.push(`child lineage rewrite failed: ${(err as Error).message}`);
  }

  let tasks: string[] = [];
  try {
    const tasksPath = resolveTasksPathForSessionPath(state.sessionPath);
    if (!tasksPath) {
      warnings.push(
        `no task store resolved from sessionPath "${state.sessionPath}"; skipped task agents rewrite`,
      );
    } else {
      tasks = (
        await rewriteTaskAgentHandle(tasksPath, oldName, newName, taskLockTimeoutMs())
      ).tasks;
    }
  } catch (err) {
    warnings.push(`task agents rewrite failed: ${(err as Error).message}`);
  }

  return { childSessions, tasks, warnings };
}
