import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, sendKeysWhenInputEmpty, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { checkSessionAlive, hasSession, renameSession } from "../../lib/core/agent/tmux.ts";
import { getProvider, hasProvider } from "../../lib/core/agent/providers/index.ts";
import {
  readState,
  renameState,
  rewriteChildParentSessions,
  withStateLock,
} from "../../lib/core/agent/session-state.ts";
import { validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { resolveTasksPathForSessionPath } from "../../lib/core/task/index.ts";
import { rewriteTaskAgentHandle } from "../../lib/core/task/link.ts";
import { taskLockTimeoutMs } from "../task/lock-timeout.ts";

export interface RenameOutcome {
  childSessions: string[];
  tasks: string[];
  warnings: string[];
}

/** One order for all, so that two renames never wait for each other. */
const inOrder = (a: string, b: string) => [a, b].sort() as [string, string];

const isTaken = (name: string) => new CliError(ErrCode.CONFLICT, `Session "${name}" already exists; choose another name`);

function renameSessionAndState(target: InputTarget, newName: string): SessionState {
  const oldName = target.handle;
  const state = readState(oldName);
  if (state?.createdAt !== target.createdAt) {
    throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
  }
  if (readState(newName) || hasSession(newName)) throw isTaken(newName);
  const alive = checkSessionAlive(oldName);
  if (alive === null) throw new Error(`Cannot determine tmux status for "${oldName}"; nothing was renamed`);
  if (alive) renameSession(oldName, newName);
  // tmux can take a while, so only the move has the state locks. A hook can have written
  // since the first read.
  const [first, second] = inOrder(oldName, newName);
  try {
    return withStateLock(first, () => withStateLock(second, () => {
      const current = readState(oldName) ?? state;
      renameState(oldName, newName, current);
      return current;
    }));
  } catch (error) {
    // Under two names yaco takes the agent for dead.
    try {
      if (alive && !readState(newName)) renameSession(newName, oldName);
    } catch {
      console.error(`Warning: the tmux session is "${newName}" now, but yaco knows it as "${oldName}". Give the old name back: tmux rename-session -t '=${newName}:' ${oldName}`);
    }
    throw error;
  }
}

export async function rename(oldName: string, newName: string): Promise<RenameOutcome> {
  validateName(oldName);
  validateName(newName);

  const target = inputTarget(oldName);
  if (oldName === newName) throw isTaken(newName);
  // Under the send locks of both names. A send that fails takes its `processing` hint back under
  // the old name, so the state must not move in between.
  const [first, second] = inOrder(oldName, newName);
  const state = await withSendLock(first, "yaco agent rename", () =>
    withSendLock(second, "yaco agent rename", () => renameSessionAndState(target, newName)));

  if (hasSession(newName) && hasProvider(state.provider)) {
    for (const input of getProvider(state.provider).command.renameInputs(newName)) {
      sendKeysWhenInputEmpty(state, input);
    }
  }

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
