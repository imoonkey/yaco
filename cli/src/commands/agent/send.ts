import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { isSlashCommand, markAgentMessage } from "../../lib/core/agent/agent-message.ts";
import { assertInputOpen, inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { closePopup, imageMarks } from "../../lib/core/agent/providers/input-box.ts";
import { sendKeys, hasSession } from "../../lib/core/agent/tmux.ts";
import { readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { readState, updateState } from "../../lib/core/agent/session-state.ts";
import { validateName, setStatus, type SessionState, type SessionStatus } from "../../lib/core/agent/model.ts";
import { inAgentProcess, resolveWhoamiMatch } from "../../lib/core/agent/whoami.ts";

export interface SendOptions {
  /** Refuse unless the session is `idle` or `processing`, so that the message never
   *  answers a dialog. Without it a message can answer a question. */
  ifReady?: boolean;
  /** Absolute paths of image files to attach after the text. Implies `ifReady`. */
  images?: readonly string[];
  /** The agent that sends. Null: a person does. */
  from?: Sender | null;
}

/** The handle is null for an agent that is no session of yaco, or whose session is not
 *  known yet. */
interface Sender {
  handle: string | null;
}

/** The agent that runs this command. The app says that its user sends, because its server
 *  can itself run in the terminal of an agent. */
function sender(): Sender | null {
  if (process.env["YACO_AGENT_SPAWNED_BY"] === "user:web") return null;
  return resolveWhoamiMatch() ?? (inAgentProcess() ? { handle: null } : null);
}

/** The very session that started the child, not a later one of that name. */
const isParent = ({ handle }: Sender, child: SessionState): boolean =>
  handle !== null && handle === child.parentSession
  && child.parentCreatedAt !== undefined && readState(handle)?.createdAt === child.parentCreatedAt;

const isReady = (status: SessionStatus) => status === "idle" || status === "processing";
const isNotBlocked = (status: SessionStatus) => status !== "blocked";

export async function sendExclusive(name: string, message: string, opts: SendOptions = {}): Promise<void> {
  validateName(name);
  const target = inputTarget(name);
  const from = sender();
  return withSendLock(name, "yaco agent send", () => send(target, message, { from, ...opts }));
}

/** Send under the lock that the caller holds. */
export function send(target: InputTarget, message: string, { ifReady = false, images = [], from = null }: SendOptions = {}): void {
  const name = target.handle;
  if (!hasSession(name)) {
    throw new Error(`Session "${name}" not found`);
  }

  // Only a plain send to a `blocked` session goes to a dialog: that is its purpose.
  const now = readState(name);
  const mustBeReady = ifReady || images.length > 0;
  const answers = !mustBeReady && now?.status === "blocked" && now.createdAt === target.createdAt;
  // The dialog of another agent waits for its user, or for the agent that started it.
  if (answers && from !== null && !isParent(from, now)) {
    throw new CliError(ErrCode.CONFLICT, "the session waits for an answer, and only its user or its parent can give one");
  }
  const accepts = mustBeReady ? isReady : isNotBlocked;
  const before = answers ? now : assertInputOpen(target, { accepts, empty: true });

  const marked = from === null || answers || isSlashCommand(message) ? message : markAgentMessage({ from: from.handle ?? "unknown-agent", text: message });
  // A space keeps the first path from the last word, and closes a popup too.
  const text = images.length > 0 ? `${marked} ` : answers ? marked : closePopup(marked, target.provider);
  const typedMarks = imageMarks(message);
  const hint = writeProcessingHint(before);
  try {
    sendKeys(name, text, (pasted, attached) => {
      if (answers) return;
      try {
        assertInputOpen(target, { accepts, empty: !pasted, marks: attached > 0 ? typedMarks + attached : 0 });
      } catch (error) {
        if (!pasted || !(error instanceof CliError)) throw error;
        throw new CliError(error.code, `${error.message}. Not sent: the text can be in the terminal`);
      }
    }, images);
  } catch (error) {
    if (hint) revertHint(before, hint);
    throw error;
  }
}

/** Write an optimistic `processing`, so that list/status show no pre-send idle buffer; the
 *  hook is still the authority and overwrites it. Text also *answers* a question, so that
 *  block clears. It grants no permission and approves no trust screen, so those stay:
 *  a flip would hide a real "needs you" state. */
function writeProcessingHint(before: SessionState): SessionState | null {
  if (before.status !== "idle" && before.blockReason !== "question") return null;
  return updateState(before, (current) => {
    if (current.statusEnteredAt !== before.statusEnteredAt || current.status !== before.status) return null; // A hook knows better.
    // One message can answer only the first of several questions: the hook says when the
    // dialog is gone.
    if (readOpenPromptsSync(current.handle, current.createdAt).open.length > 0) return null;
    const hint = { ...current };
    setStatus(hint, "processing");
    return hint;
  });
}

/** Take the hint back, unless the session or a hook wrote a newer status meanwhile. */
function revertHint(before: SessionState, hint: SessionState): void {
  if (!hasSession(hint.handle)) return;
  const { status, statusEnteredAt, blockReason, idleReason, notice } = before;
  updateState(hint, (current) => (current.statusEnteredAt === hint.statusEnteredAt
    ? { ...current, status, statusEnteredAt, blockReason, idleReason, notice }
    : null));
}
