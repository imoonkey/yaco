import { existsSync, statSync } from "node:fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { assertInputOpen, inputTarget, takesText, withdraw, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { setStatus, validateName } from "../../lib/core/agent/model.ts";
import { claudeChatLog } from "../../lib/core/agent/providers/claude-chat-log.ts";
import { claudeQueue, isEditable, leftQueue } from "../../lib/core/agent/providers/claude-queue.ts";
import { holdsExactly, offersQueue } from "../../lib/core/agent/providers/input-box.ts";
import { readState, updateState } from "../../lib/core/agent/session-state.ts";
import { captureScreen, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

const RETURN_MS = 1500;
const LOG_MS = 3000;
const LOG_POLL_MS = 50;

const conflict = (reason: string) => new CliError(ErrCode.CONFLICT, reason);
/** The key went out, so a refusal would be wrong: it says that nothing was done. */
const unknown = (reason: string) => new CliError(ErrCode.TIMEOUT, reason, { unknown: true });
const withoutEnds = (text: string) => text.replace(/[ \t]+$/gm, "").trimEnd();

/** Empty the input box of a text that the caller has. `waiting`: first bring the messages that wait
 * for the end of the turn into that box. The turn goes on. */
export async function takeBack(name: string, text: string, { waiting = false }: { waiting?: boolean } = {}): Promise<void> {
  validateName(name);
  if (!text.trim()) throw new CliError(ErrCode.USAGE, "the text on stdin is empty");
  const target = inputTarget(name);
  // A blank line ends the box of Codex, so its text is never surely known.
  if (target.provider !== "claude") throw conflict("only Claude has messages that can come back");
  await withSendLock(name, "yaco agent take-back", async () => {
    if (waiting) {
      await pullWaiting(target, text);
      emptyPulled(target, text);
    } else {
      emptyBox(target, text);
      endTurn(target);
    }
  });
}

function emptyBox(target: InputTarget, text: string): void {
  assertInputOpen(target, { accepts: takesText, typed: text, waitMs: RETURN_MS });
  if (!holdsExactly(captureScreen(target.handle), target.provider, text)) throw conflict("the input box of the terminal holds other text");
  if (!withdraw(target, text, true)) throw conflict("the input box of the terminal still holds text; send or delete it there");
}

/** The messages are out of the queue: when they stay in the box, the agent never gets them. */
function emptyPulled(target: InputTarget, text: string): void {
  try {
    emptyBox(target, text);
  } catch (error) {
    throw unknown(`the message is in the input box of the terminal: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The key takes all that waits, also what another device or an agent sent. */
async function pullWaiting(target: InputTarget, text: string): Promise<void> {
  const state = assertInputOpen(target, { accepts: ({ status }) => status === "processing", typed: "", waitMs: 0 });
  const log = claudeChatLog(state);
  if (!log || !existsSync(log)) throw conflict("the session has no log yet");
  const end = statSync(log).size;
  const all = await claudeQueue(log, end);
  const queue = all.filter(isEditable);
  if (queue.length === 0) throw conflict("the agent has the message already");
  if (withoutEnds(queue.map(withoutEnds).join("\n")) !== withoutEnds(text)) throw conflict("other messages wait too; edit them in the terminal");
  if (!offersQueue(captureScreen(target.handle), target.provider)) throw conflict("the agent has the message already");
  sendRawKeys(target.handle, "Up");
  const deadline = Date.now() + LOG_MS;
  let wentTo = await leftQueue(log, end, all);
  while (wentTo === null && Date.now() < deadline) {
    sleepSync(LOG_POLL_MS);
    wentTo = await leftQueue(log, end, all);
  }
  if (wentTo === "box") return;
  if (wentTo === null) throw unknown("the log does not say if the message came back; look in the input box of the terminal");
  dropCopy(target, queue.at(-1)!);
  throw conflict("the agent has the message already");
}

/** The agent was faster than the key, which then brings the newest prompt of the history. */
function dropCopy(target: InputTarget, text: string): void {
  try {
    emptyBox(target, text);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    throw conflict(`the agent has the message already. In the terminal: ${error.message}`);
  }
}

/** The prompt of a turn is back in the box before any output: no hook tells that the turn is over. */
function endTurn(target: InputTarget): void {
  if (readState(target.handle)?.status !== "processing") return;
  updateState(target, (current) => {
    if (current.status !== "processing") return null;
    const next = { ...current };
    setStatus(next, "idle");
    next.idleReason = "interrupted";
    return next;
  });
}
