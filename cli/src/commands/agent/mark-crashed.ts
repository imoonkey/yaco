/** False, and no write, when the state is gone, a newer session has the handle, or a kill
 * sentinel says that the end was intended. -> See: `doc/main/cli/state-contract.md` */
import { updateState } from "../../lib/core/agent/session-state.ts";
import { deletePrompts } from "../../lib/core/agent/prompt-store.ts";
import { setStatus } from "../../lib/core/agent/model.ts";
import { killSentinelMatches } from "../../lib/core/agent/kill-sentinel.ts";

export function markCrashed(handle: string, exitCode: number, createdAt: string): boolean {
  return updateState({ handle, createdAt }, (current) => {
    if (killSentinelMatches(handle, createdAt)) return null;
    const crashed = { ...current, exitCode };
    setStatus(crashed, "crashed");
    deletePrompts(handle);
    return crashed;
  }) !== null;
}
