import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { assertInputOpen, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { sendRawKeys } from "../../lib/core/agent/tmux.ts";

/** Stop the current turn with one Escape. False, and no key, when no turn runs. An
 *  Escape in a dialog would deny it, so an open dialog is a CONFLICT. */
export function interrupt(name: string): Promise<boolean> {
  validateName(name);
  return withSendLock(name, "yaco agent interrupt", () => {
    const state = readState(name);
    if (!state) throw new CliError(ErrCode.NOT_FOUND, `Session "${name}" not found`);
    try {
      assertInputOpen(state, { accepts: (status) => status === "processing" });
    } catch (error) {
      if (readState(name)?.status !== "processing") return false; // No turn runs, or it ended meanwhile.
      throw error;
    }
    sendRawKeys(name, "Escape");
    return true;
  });
}
