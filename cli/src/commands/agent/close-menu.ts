import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, withSendLock } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { inputBoxOpen } from "../../lib/core/agent/providers/input-box.ts";
import { readMenu } from "../../lib/core/agent/providers/menu.ts";
import { readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { captureScreen, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

const CLOSE_MS = 2000;
const POLL_MS = 100;

/** One Escape to a menu that says that it closes it. True when the input box is back. */
export async function closeMenu(name: string): Promise<boolean> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent close-menu", () => {
    const menu = readMenu(captureScreen(name), target.provider);
    // After the look: the hook of a dialog can come before its first paint.
    const state = readState(name);
    if (state?.createdAt !== target.createdAt) throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
    if (menu === null) return true;
    const waits = (state.status !== "idle" && state.status !== "processing") || readOpenPromptsSync(name, state.createdAt).open.length > 0;
    if (waits || !menu.closes) throw new CliError(ErrCode.CONFLICT, "Escape does not surely close what the terminal shows; look there");
    sendRawKeys(name, "Escape");
    for (const start = Date.now(); Date.now() - start < CLOSE_MS; sleepSync(POLL_MS)) {
      if (inputBoxOpen(captureScreen(name), target.provider)) return true;
    }
    return false;
  });
}
