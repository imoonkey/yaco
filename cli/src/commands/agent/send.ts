import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { isSlashCommand, markAgentMessage } from "../../lib/core/agent/agent-message.ts";
import { assertInputOpen, assertKnown, assertSubmitted, inputTarget, takesText, withdraw, withSendLock, type InputCheck, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { hiddenDialog } from "../../lib/core/agent/providers/hidden-dialog.ts";
import { openInbox } from "../../lib/core/agent/inbox.ts";
import { closePopup, imageMarks, inputBoxOpen, startsWithDraft } from "../../lib/core/agent/providers/input-box.ts";
import { isParentOf } from "../../lib/core/agent/projection.ts";
import { captureScreen, hasSession, pasteChunks, pasteText, sendKeys } from "../../lib/core/agent/tmux.ts";
import { REASONS } from "../../lib/core/agent/prompt-view.ts";
import { readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { CODEX_PLAN } from "../../lib/core/agent/prompts.ts";
import { readState, updateState } from "../../lib/core/agent/session-state.ts";
import { showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { sleepSync } from "../../lib/core/sleep.ts";
import { noSession } from "./no-session.ts";
import { SCHEDULE_SENDER, stripAnsi, validateName, setStatus, startCompact, type SessionState } from "../../lib/core/agent/model.ts";
import { callingAgent, type CallingAgent } from "../../lib/core/agent/whoami.ts";

export interface SendOptions {
  /** Refuse unless the session is `idle` or `processing`. Without it a message can answer a
   * question. */
  ifReady?: boolean;
  /** Absolute paths. Implies `ifReady`. */
  images?: readonly string[];
  from?: CallingAgent | null;
  /** The prompt of a schedule: not of the user, and only for an idle session. */
  scheduled?: boolean;
  /** The session id that the text is for: the name can have another one by now. */
  conversation?: string;
  /** Leave the text in the empty input box: the user finishes and sends it. */
  draft?: boolean;
}

/** Null for a person. The app says that its user calls, because its server can run in the
 * terminal of an agent. */
export const sender = (): CallingAgent | null =>
  process.env["YACO_AGENT_SPAWNED_BY"] === "user:web" ? null : callingAgent();

/** The dialog of another agent waits for its user, or for the agent that started it. */
export function assertMayAnswer(from: CallingAgent | null, session: SessionState, refusal = "the session waits for an answer, and only its user or its parent can give one"): void {
  if (from !== null && (from === "unknown" || !isParentOf(from, session))) throw new CliError(ErrCode.CONFLICT, refusal);
}

const SCHEDULE: CallingAgent = { handle: SCHEDULE_SENDER, createdAt: "", sessionId: "" };

const isIdle = ({ status }: SessionState) => status === "idle";
const isReady = ({ status }: SessionState) => status === "idle" || status === "processing";

export async function sendExclusive(name: string, message: string, opts: SendOptions = {}): Promise<void> {
  validateName(name);
  const target = inputTarget(name);
  const from = opts.scheduled ? SCHEDULE : sender();
  return withSendLock(name, "yaco agent send", async () => {
    if (opts.draft) return pasteDraft(target, message, opts);
    if (!(await sentToInbox(target, message, { from, ...opts }))) send(target, message, { from, ...opts });
  });
}

const markFrom = (from: CallingAgent, text: string): string =>
  markAgentMessage({ from: from === "unknown" ? "unknown-agent" : from.handle, text });

/** False when the message must go through the input box: also an answer, which goes to a dialog, and the prompt of a
 * schedule. That is an order of the user, and Claude tells the agent that a message in its inbox is not. */
async function sentToInbox(target: InputTarget, message: string, { from = null, ifReady = false, images = [], scheduled = false, conversation }: SendOptions): Promise<boolean> {
  const state = readState(target.handle);
  if (from === null || scheduled || images.length > 0 || isSlashCommand(message) || state?.createdAt !== target.createdAt) return false;
  if (conversation !== undefined && state.sessionId !== conversation) return false;
  if (ifReady && !isReady(state)) return false;
  if (!takesText(state) && from !== "unknown" && isParentOf(from, state)) return false;
  const inbox = hasSession(target.handle) ? await openInbox(state) : null;
  if (!inbox) return false;
  // The menu of a limit can be open, and then the message waits.
  const hint = state.status === "idle" && state.idleReason !== "limit" ? writeProcessingHint(state, false) : null;
  if (await inbox.deliver(markFrom(from, message))) return true;
  if (hint) revertHint(state, hint);
  throw new CliError(ErrCode.CONFLICT, `the message went to the inbox of the session, but its log does not show it. Do not send it again before you look: yaco agent capture ${target.handle}`);
}

const assertConversation = (now: SessionState | null, conversation: string | undefined): void => {
  if (conversation !== undefined && now?.sessionId !== conversation) throw new CliError(ErrCode.CONFLICT, "the session has another conversation now");
};

function pasteDraft(target: InputTarget, text: string, { conversation }: SendOptions): void {
  assertConversation(readState(target.handle), conversation);
  assertSession(target.handle);
  if (startsWithDraft(captureScreen(target.handle), target.provider, text)) return;
  firstLook(target, isReady);
  const chunks = pasteChunks(text);
  const check = (typed: string, screen?: string) => {
    try {
      assertInputOpen(target, { accepts: isReady, typed, screen });
    } catch (error) {
      if (!typed || !(error instanceof CliError)) throw error;
      throw new CliError(error.code, `${error.message}. The text can be in the terminal`);
    }
  };
  pasteText(target.handle, chunks, (count, screen) => check(chunks.slice(0, count).join(""), screen));
  check(text);
}

/** Many commands of a TUI start no turn, and then no hook would end the hint. */
const isCommand = (text: string): boolean => isSlashCommand(text) || text.startsWith("!");
const COMMAND_SETTLE_MS = 1500;
const COMMAND_POLL_MS = 150;

/** After its Enter: the hook of a prompt tells that the command works. Without one the screen does,
 * at the end only: for one frame each command looks like work. */
function settleCommand(target: InputTarget, text: string, before: SessionState): void {
  for (const start = Date.now(); hasSession(target.handle); sleepSync(COMMAND_POLL_MS)) {
    const screen = captureScreen(target.handle);
    assertKnown(target, text, screen);
    if (readState(target.handle)?.statusEnteredAt !== before.statusEnteredAt) return;
    if (Date.now() - start < COMMAND_SETTLE_MS) continue;
    if (before.status === "idle" && inputBoxOpen(screen, target.provider) && showsBusy(stripAnsi(screen))) writeProcessingHint(before, false);
    return;
  }
}

/** The caller holds the send lock. */
export function send(target: InputTarget, message: string, { ifReady = false, images = [], from = null, scheduled = false, conversation }: SendOptions = {}): void {
  const name = target.handle;
  // Only a plain send to a `blocked` session goes to a dialog: that is its purpose. An unknown
  // startup screen gets nothing.
  const now = readState(name);
  assertConversation(now, conversation);
  const mustBeReady = ifReady || scheduled || images.length > 0;
  const answers = !mustBeReady && now !== null && !takesText(now) && now.createdAt === target.createdAt;
  if (answers) {
    assertSession(name);
    assertMayAnswer(from, now);
    // The menu ignores the text, and the Enter starts the work.
    if (readOpenPromptsSync(name, now.createdAt).open.some(({ tool }) => tool === CODEX_PLAN)) {
      throw new CliError(ErrCode.CONFLICT, "Codex asks if it implements its plan: answer that first, in Chat, in the terminal or with `yaco agent answer`");
    }
    // The Enter after the text would allow what the dialog shows now.
    if (from !== null && now.blockReason === "permission") {
      throw new CliError(ErrCode.CONFLICT, "the session waits for a permission: answer it with `yaco agent answer`");
    }
  }
  const accepts = mustBeReady ? isReady : takesText;
  const before = answers ? now : firstLook(target, scheduled ? isIdle : accepts); // The hint then says `processing`.

  const marked = from === null || answers || isSlashCommand(message) ? message : markFrom(from, message);
  // A space keeps the first path from the last word, and closes a popup too.
  const text = images.length > 0 ? `${marked} ` : answers ? marked : closePopup(marked, target.provider);
  const marks = images.length > 0 ? imageMarks(message) + images.length : 0;
  const isCompact = /^\/compact(\s|$)/.test(message);
  const settles = !answers && !isCompact && !scheduled && images.length === 0 && isCommand(marked);
  const hint = settles ? null : writeProcessingHint(before, isCompact, scheduled && isSlashCommand(message) ? message.trim() : undefined);
  try {
    sendKeys(name, text, (typed, attached, screen) => {
      if (answers) {
        const hidden = hiddenDialog(screen, target.provider);
        if (hidden) throw new CliError(ErrCode.CONFLICT, `${REASONS[hidden]}${typed ? " A part of the text can be in the terminal" : " Nothing was sent"}`);
        return;
      }
      try {
        assertInputOpen(target, { accepts, typed, marks: attached > 0 ? marks - images.length + attached : 0, screen });
      } catch (error) {
        if (!typed || !(error instanceof CliError)) throw error;
        const isGone = attached === 0 && withdraw(target, text);
        throw new CliError(error.code, `${error.message}. ${isGone ? "Not sent" : "Not sent: the text can be in the terminal"}`);
      }
    }, images);
    if (!answers) assertSubmitted(target, text, marks);
    if (settles) settleCommand(target, text, before);
  } catch (error) {
    if (hint) revertHint(before, hint);
    throw error;
  }
}

function assertSession(name: string): void {
  if (!hasSession(name)) throw noSession(name);
}

function firstLook(target: InputTarget, accepts: InputCheck["accepts"]): SessionState {
  try {
    return assertInputOpen(target, { accepts, typed: "" });
  } catch (error) {
    if (!(error instanceof CliError)) assertSession(target.handle);
    throw error;
  }
}

/** Text also answers a question, so that block clears. It grants no permission and approves no
 * trust screen: those stay. */
function writeProcessingHint(before: SessionState, isCompact: boolean, scheduledCommand?: string): SessionState | null {
  if (before.status !== "idle" && before.blockReason !== "question") return null;
  return updateState(before, (current) => {
    if (current.statusEnteredAt !== before.statusEnteredAt || current.status !== before.status) return null; // A hook knows better.
    // One message can answer only the first of several questions: the hook says when the dialog is
    // gone.
    if (readOpenPromptsSync(current.handle, current.createdAt).open.length > 0) return null;
    const hint = { ...current, scheduledCommand };
    if (isCompact) startCompact(hint);
    else setStatus(hint, "processing");
    return hint;
  });
}

/** Take the hint back, unless the session or a hook wrote a newer status meanwhile. */
function revertHint(before: SessionState, hint: SessionState): void {
  if (!hasSession(hint.handle)) return;
  const { status, statusEnteredAt, blockReason, idleReason, notice } = before;
  updateState(hint, (current) => (current.statusEnteredAt === hint.statusEnteredAt && current.turn?.id === hint.turn?.id
    ? { ...current, status, statusEnteredAt, blockReason, idleReason, notice, beforeCompact: undefined, scheduledCommand: undefined }
    : null));
}
