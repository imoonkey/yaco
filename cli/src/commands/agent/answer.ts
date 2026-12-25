/** An answer is for one prompt, by its id. Each key needs a fresh screen that shows this prompt,
 * and the result is written before the last key. -> See: `doc/main/cli/prompts.md#answer` */

import { appendFileSync } from "node:fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { setStatus, stripAnsi, validateName } from "../../lib/core/agent/model.ts";
import { withOpenPrompts } from "../../lib/core/agent/hook-event.ts";
import { deleteOpenRecords, readOpenPromptsSync, readResultsSync, saveResult } from "../../lib/core/agent/prompt-store.ts";
import type { PromptQuestion, PromptReply, PromptResult, QuestionAnswer } from "../../lib/core/agent/prompts.ts";
import { isDialogUntouched, matchPrompt, mayTakeKey, REASONS, type PermissionMatch, type PromptMatch, type QuestionMatch } from "../../lib/core/agent/prompt-view.ts";
import { isPlaceholderText, isUntouched, type Dialog } from "../../lib/core/agent/providers/dialog.ts";
import { nextKey, otherApprovalKey, permissionKey, refusePlanKey, type DialogStep } from "../../lib/core/agent/providers/dialog-keys.ts";
import { showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { hiddenDialog } from "../../lib/core/agent/providers/hidden-dialog.ts";
import { inputBoxOpen } from "../../lib/core/agent/providers/input-box.ts";
import { readState, updateState, withStateLock, writeState } from "../../lib/core/agent/session-state.ts";
import { captureScreen, pasteText, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { assertMayAnswer, sender } from "./send.ts";
import type { CallingAgent } from "../../lib/core/agent/whoami.ts";
import { answersLog } from "../../lib/core/paths/yaco-home.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

export type AnswerRequest = PromptReply & { id: string };
/** Scroll Claude down to its dialog: no answer. */
export type ShowRequest = { id: string; show: true };

const MAX_TEXT_CHARS = 500;
/** A hook can be later than the paint of its dialog. */
const SECOND_LOOK_MS = 300;
/** A key goes out only this soon after the look that allows it. */
const LOOK_MAX_AGE_MS = 100;
const EFFECT_WAIT_MS = 1000;
/** A hook is a process of its own, and slow on a busy machine. */
const CONFIRM_WAIT_MS = 5000;
const POLL_MS = 20;
/** With the waits for the lock and the hook, less than a caller waits before it stops this
 * process. */
const TOTAL_MS = 18_000;

/** All but the line break and the joiner of an emoji. */
const HIDDEN_CHARACTER = /(?![\n\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const TOO_SLOW = "the terminal is too slow to answer safely";

const invalid = (message: string) => new CliError(ErrCode.USAGE, `invalid answer: ${message}`);

export function parseAnswerRequest(raw: string): AnswerRequest | ShowRequest {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid("not JSON");
  }
  const { id, answers, decision, text, row, show } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !id) throw invalid("id required");
  if (show !== undefined) {
    if (show !== true || [answers, decision, text, row].some((field) => field !== undefined)) throw invalid("show must be true, with no answer");
    return { id, show };
  }
  if (decision !== undefined) {
    if (answers !== undefined || (decision !== "allow" && decision !== "deny")) throw invalid("decision must be allow or deny, with no answers");
    if (row !== undefined) {
      if (typeof row !== "string" || decision !== "allow" || text !== undefined) throw invalid("a row is for allow, with no text");
      return { id, decision, row };
    }
    if (text === undefined) return { id, decision };
    if (decision !== "deny") throw invalid("only a refusal takes a text");
    return { id, decision, text: parseText(text).replace(/\n+/g, "\n") };
  }
  if (!Array.isArray(answers) || answers.length === 0) throw invalid("answers required");
  return { id, answers: answers.map(parseAnswer) };
}

function parseAnswer(value: unknown): QuestionAnswer {
  const { options, text } = (value ?? {}) as Record<string, unknown>;
  if (!Array.isArray(options) || !options.every((option) => Number.isInteger(option) && option >= 0)) {
    throw invalid("options must be a list of indexes");
  }
  if (new Set(options).size !== options.length) throw invalid("an option is there twice");
  const sorted = (options as number[]).toSorted((a, b) => a - b);
  return text === undefined ? { options: sorted } : { options: sorted, text: parseText(text) };
}

function parseText(text: unknown): string {
  if (typeof text !== "string") throw invalid("text must be a string");
  // The screen does not show spaces of any kind at the end of a line.
  const typed = text.replace(/[^\S\n]+$/gm, "").trim();
  if (!typed) throw invalid("text is empty");
  if ([...typed].length > MAX_TEXT_CHARS) throw invalid(`text is longer than ${MAX_TEXT_CHARS} characters`);
  if (HIDDEN_CHARACTER.test(typed)) throw invalid("text has a character that does not show");
  if (isPlaceholderText(typed.split("\n")[0]!)) throw invalid("the terminal shows this text in an empty field; use other words");
  return typed;
}

function checkAnswers(questions: PromptQuestion[], answers: QuestionAnswer[]): void {
  if (answers.length !== questions.length) throw invalid("one answer for each question");
  for (const [i, { options, text }] of answers.entries()) {
    const question = questions[i]!;
    if (options.some((option) => option >= question.options.length)) throw invalid("no such option");
    const count = options.length + (text === undefined ? 0 : 1);
    if (question.multiSelect ? count === 0 : count !== 1) {
      throw invalid(question.multiSelect ? "choose at least one option" : "choose one option, or write a text");
    }
  }
}

/** True when the answer went out now, false when it already had. */
export async function answer(name: string, request: AnswerRequest | ShowRequest): Promise<boolean> {
  validateName(name);
  const target = inputTarget(name);
  const from = sender();
  return withSendLock(name, "yaco agent answer", () => {
    const now = readState(name);
    if (now?.createdAt === target.createdAt) assertMayAnswer(from, now);
    if ("show" in request) return showDialog(target, request.id);
    if (from !== null && "row" in request) throw new CliError(ErrCode.CONFLICT, "only the user can choose this row");
    const held = readResultsSync(name).find((result) => result.id === request.id);
    if (held) return repeat(held, request);
    try {
      new Answering(target, request).run();
    } finally {
      if (from === null) noteRefusal(target, request);
      logAnswer(target, request, from);
    }
    return true;
  });
}

/** Ctrl+End moves no row and no text of a dialog, so it is safe also when the user is faster. */
function showDialog({ handle, createdAt, provider }: InputTarget, id: string): true {
  const { open, complete } = readOpenPromptsSync(handle, createdAt);
  const isOnlyOne = complete && open.length === 1 && open[0]!.id === id;
  if (isOnlyOne && hiddenDialog(captureScreen(handle), provider) === "scrolledUp") sendRawKeys(handle, "C-End");
  return true;
}

/** No hook tells the words of a refusal. */
function noteRefusal(target: InputTarget, request: AnswerRequest): void {
  const isSent = readResultsSync(target.handle).some(({ id, state }) => id === request.id && state !== "partial");
  if (isSent && "text" in request && request.text !== undefined) updateState(target, (state) => ({ ...state, userAt: new Date().toISOString() }));
}

/** An answer that reached the terminal must not fail because of its log. */
function logAnswer({ handle, createdAt }: InputTarget, request: AnswerRequest, from: CallingAgent | null): void {
  const result = readResultsSync(handle).find(({ id }) => id === request.id);
  if (!result) return;
  const by = from === null ? "user" : from === "unknown" ? from : from.handle;
  const decision = "decision" in request ? request.decision : "answers";
  const line = { at: new Date().toISOString(), session: handle, createdAt, id: request.id, by, decision, ...("row" in request && { row: request.row }), state: result.state };
  try {
    appendFileSync(answersLog(), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (error) {
    console.error(`yaco: cannot log the answer: ${(error as Error).message}`);
  }
}

const ended = () => new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
const partial = () => new CliError(ErrCode.CONFLICT, REASONS.partial, { partial: true });
const unknown = () => new CliError(ErrCode.INTERNAL, REASONS.unknown, { unknown: true });

const replyOf = (reply: PromptReply): PromptReply => ("answers" in reply ? { answers: reply.answers } : { decision: reply.decision, text: reply.text, row: reply.row });

function repeat(held: PromptResult, request: AnswerRequest): false {
  if (held.state === "partial") throw partial();
  if (JSON.stringify(replyOf(held)) !== JSON.stringify(replyOf(request))) throw new CliError(ErrCode.CONFLICT, REASONS.confirmed);
  if (held.state === "unknown") throw unknown();
  return false;
}

/** The review comes after the last question. */
const pageOf = (dialog: Dialog): number => (dialog.kind === "review" ? dialog.total : dialog.index);

type Look = PromptMatch & { at: number };

class Answering {
  private touched = false;
  private page = 0;
  private readonly deadline = Date.now() + TOTAL_MS;

  constructor(private readonly target: InputTarget, private readonly request: AnswerRequest) {}

  run(): void {
    this.lookUntouched();
    sleepSync(SECOND_LOOK_MS);
    this.lookUntouched();
    let lastKey: string;
    try {
      lastKey = this.pressUntilLast();
    } catch (error) {
      if (this.save(this.touched ? "partial" : null)) return;
      throw this.touched ? partial() : error;
    }
    // From here on the result is `unknown` until something proves it: also a key that failed can
    // have arrived.
    try {
      sendRawKeys(this.target.handle, lastKey);
    } catch {
      throw unknown();
    }
    if (!this.isConfirmed()) throw unknown();
  }

  private look(): Look {
    const at = Date.now();
    const screen = captureScreen(this.target.handle);
    // After the screen: the hook of a dialog comes before its first paint.
    const { handle, createdAt, provider } = this.target;
    if (readState(handle)?.createdAt !== createdAt) throw ended();
    const prompts = readOpenPromptsSync(handle, createdAt);
    const match = matchPrompt(prompts, screen, provider);
    if (typeof match === "string") throw new CliError(ErrCode.CONFLICT, match);
    if (!mayTakeKey(match, prompts)) throw new CliError(ErrCode.CONFLICT, REASONS.uncertain);
    if (match.record.id !== this.request.id) throw new CliError(ErrCode.CONFLICT, "the terminal shows another prompt now");
    return { ...match, at };
  }

  private lookUntouched(): void {
    const seen = this.look();
    if ("questions" in seen) checkAnswers(seen.questions, this.answers());
    else if (this.decision() && this.isForPlan() && seen.dialog.shown.kind !== "plan") throw invalid("only a plan of Claude takes a text or a row");
    if (!isDialogUntouched(seen.dialog)) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
  }

  private answers(): QuestionAnswer[] {
    if ("answers" in this.request) return this.request.answers;
    throw invalid("this prompt is a question");
  }

  private decision(): "allow" | "deny" {
    if ("decision" in this.request) return this.request.decision;
    throw invalid("this prompt is a permission request");
  }

  private extra(field: "text" | "row"): string | undefined {
    return "decision" in this.request ? this.request[field] : undefined;
  }

  private isForPlan(): boolean {
    return this.extra("text") !== undefined || this.extra("row") !== undefined;
  }

  private nextStep(seen: Look): DialogStep {
    return "permission" in seen ? this.nextPermissionStep(seen) : this.nextQuestionStep(seen);
  }

  private nextPermissionStep({ dialog }: PermissionMatch): DialogStep {
    if (!this.touched && !isDialogUntouched(dialog)) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
    const [text, row] = [this.extra("text"), this.extra("row")];
    if (dialog.shown.kind === "plan" && text !== undefined) {
      const step = refusePlanKey(dialog.shown, text);
      if (!step) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
      return step;
    }
    const key = dialog.shown.kind === "plan" && row !== undefined ? otherApprovalKey(dialog.shown, row) : permissionKey(dialog, this.decision());
    if (!key) throw new CliError(ErrCode.CONFLICT, REASONS.otherRow);
    return { key, commit: true, isDone: () => false };
  }

  private nextQuestionStep({ dialog, questions }: QuestionMatch): DialogStep {
    const isBegun = pageOf(dialog) !== this.page || (!this.touched && !isUntouched(dialog));
    if (isBegun) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
    const step = nextKey(dialog, questions, this.answers());
    if (!step) throw new CliError(ErrCode.CONFLICT, REASONS.notShown);
    return step;
  }

  /** Each round is one key, decided from its own look. */
  private pressUntilLast(): string {
    let saved = false;
    while (Date.now() < this.deadline) {
      const seen = this.look();
      const step = this.nextStep(seen);
      if (step.commit && !saved) {
        this.save("unknown");
        saved = true;
        continue; // Look again: the write took time.
      }
      if (Date.now() - seen.at > LOOK_MAX_AGE_MS) continue;
      if (step.commit && "key" in step) return step.key;
      if ("paste" in step) {
        pasteText(this.target.handle, [step.paste], () => {
          this.refresh(seen, step.paste); // To load the text took time.
          this.touched = true;
        });
      } else {
        this.touched = true;
        sendRawKeys(this.target.handle, step.key);
      }
      this.waitForEffect(step);
    }
    throw new CliError(ErrCode.CONFLICT, TOO_SLOW);
  }

  private refresh(seen: Look, paste: string): void {
    while (Date.now() - seen.at > LOOK_MAX_AGE_MS) {
      if (Date.now() >= this.deadline) throw new CliError(ErrCode.CONFLICT, TOO_SLOW);
      seen = this.look();
      const step = this.nextStep(seen);
      if (!("paste" in step) || step.paste !== paste) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
    }
  }

  private waitForEffect(step: DialogStep): void {
    const until = Date.now() + EFFECT_WAIT_MS;
    while (true) {
      const seen = this.lookOrNull();
      if (seen && step.isDone(seen.dialog)) {
        if ("questions" in seen) this.page = pageOf(seen.dialog);
        return;
      }
      if (Date.now() >= until) throw new CliError(ErrCode.CONFLICT, "the terminal did not take a key");
      sleepSync(POLL_MS);
    }
  }

  /** Null while the TUI paints. */
  private lookOrNull(): Look | null {
    try {
      return this.look();
    } catch (error) {
      if (error instanceof CliError && error.code === ErrCode.CONFLICT) return null;
      throw error;
    }
  }

  /** For a question the screen proves nothing, because a cancel closes the dialog too: its hook
   * compares what the provider took. A permission has no hook in time. */
  private isConfirmed(): boolean {
    const until = Date.now() + CONFIRM_WAIT_MS;
    let goneAt: number | null = null;
    while (Date.now() < until) {
      sleepSync(POLL_MS);
      if (this.hasProof()) return true;
      if ("answers" in this.request) continue;
      const screen = captureScreen(this.target.handle);
      if (!this.isGone(screen)) goneAt = null;
      else if (goneAt === null) goneAt = Date.now();
      else if (Date.now() - goneAt >= SECOND_LOOK_MS) return this.close(screen);
    }
    return false;
  }

  /** Something that is known has taken the place of the dialog. */
  private isGone(screen: string): boolean {
    const { handle, createdAt, provider } = this.target;
    if (inputBoxOpen(screen, provider)) return true;
    const next = matchPrompt(readOpenPromptsSync(handle, createdAt), screen, provider);
    return typeof next !== "string" && next.record.id !== this.request.id;
  }

  /** Do for a permission what no hook does now. False when a hook was here first and did not
   * confirm it. */
  private close(screen: string): boolean {
    const { handle, createdAt } = this.target;
    return withStateLock(handle, () => {
      if (this.hasProof()) return true;
      const state = readState(handle);
      const { open } = readOpenPromptsSync(handle, createdAt);
      const own = open.find((record) => record.id === this.request.id);
      if (state?.createdAt !== createdAt || state.status === "crashed" || !own) return false;
      saveResult(handle, createdAt, own.id, { ...this.request, state: "confirmed" });
      deleteOpenRecords(handle, [own]);
      if (own !== open[0]) return true; // The state is about the oldest one.
      // A denial ends the turn of the main agent, but not that of a subagent. One with a text goes on.
      const isEnd = this.decision() === "deny" && this.extra("text") === undefined && own.agentType === undefined && !showsBusy(stripAnsi(screen));
      const next = { ...state };
      setStatus(next, isEnd ? "idle" : "processing");
      if (isEnd) next.idleReason = "interrupted"; // By the user: no "Your turn".
      writeState(withOpenPrompts(next, open.slice(1)));
      return true;
    });
  }

  /** True, and nothing written, when a hook has confirmed the answer: somebody in the terminal
   * pressed the same last key first. */
  private save(state: PromptResult["state"] | null): boolean {
    const { handle, createdAt } = this.target;
    return withStateLock(handle, () => {
      if (this.hasProof()) return true;
      const session = readState(handle);
      if (session?.createdAt !== createdAt || session.status === "crashed") throw ended(); // Its prompts are deleted.
      saveResult(handle, createdAt, this.request.id, state && { ...this.request, state });
      return false;
    });
  }

  private hasProof(): boolean {
    return readResultsSync(this.target.handle).some(({ id, state }) => id === this.request.id && state === "confirmed");
  }
}
