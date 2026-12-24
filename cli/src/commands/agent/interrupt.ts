import { assertInputOpen, inputTarget, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { sendRawKeys } from "../../lib/core/agent/tmux.ts";

export async function interrupt(name: string): Promise<boolean> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent interrupt", () => {
    try {
      assertInputOpen(target, { accepts: ({ status }) => status === "processing" });
    } catch (error) {
      if (readState(name)?.status !== "processing") return false;
      throw error;
    }
    sendRawKeys(name, "Escape");
    return true;
  });
}
