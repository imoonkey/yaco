/** `yaco agent answer <name> --stdin` — answer the question that a session shows.
 *
 *  An answer is for one prompt, by its id. Each key needs a fresh screen that shows this
 *  prompt, word for word, and no other record that could be meant. A result is written
 *  before the last key and never sent again: a retry after a lost response gets it.
 *  -> See: `doc/main/cli/prompts.md#answer`. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { readOpenPromptsSync, readResultsSync, saveResult } from "../../lib/core/agent/prompt-store.ts";
import type { PromptQuestion, PromptResult, QuestionAnswer } from "../../lib/core/agent/prompts.ts";
import { matchPrompt, REASONS, type PromptMatch } from "../../lib/core/agent/prompt-view.ts";
import { isPlaceholderText, isUntouched, type Dialog } from "../../lib/core/agent/providers/dialog.ts";
import { nextKey, type DialogStep } from "../../lib/core/agent/providers/dialog-keys.ts";
import { readState, withStateLock } from "../../lib/core/agent/session-state.ts";
import { captureScreen, pasteText, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

export interface AnswerRequest {
  id: string;
  answers: QuestionAnswer[];
}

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
 *  process. */
const TOTAL_MS = 18_000;

/** All but the line break and the joiner of an emoji. */
const HIDDEN_CHARACTER = /(?![\n\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const TOO_SLOW = "the terminal is too slow to answer safely";

const invalid = (message: string) => new CliError(ErrCode.USAGE, `invalid answer: ${message}`);

/** Validate the JSON of the caller; what it means for the questions comes later. */
export function parseAnswerRequest(raw: string): AnswerRequest {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid("not JSON");
  }
  const { id, answers } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !id) throw invalid("id required");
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
  if (text === undefined) return { options: sorted };
  if (typeof text !== "string") throw invalid("text must be a string");
  // The screen does not show spaces of any kind at the end of a line.
  const typed = text.replace(/[^\S\n]+$/gm, "").trim();
  if (!typed) throw invalid("text is empty");
  if ([...typed].length > MAX_TEXT_CHARS) throw invalid(`text is longer than ${MAX_TEXT_CHARS} characters`);
  if (HIDDEN_CHARACTER.test(typed)) throw invalid("text has a character that does not show");
  if (isPlaceholderText(typed.split("\n")[0]!)) throw invalid("the terminal shows this text in an empty field; use other words");
  return { options: sorted, text: typed };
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
export async function answer(name: string, request: AnswerRequest): Promise<boolean> {
  validateName(name);
  const target = inputTarget(name);
  return withSendLock(name, "yaco agent answer", () => {
    const held = readResultsSync(name).find((result) => result.id === request.id);
    if (held) return repeat(held, request);
    new Answering(target, request).run();
    return true;
  });
}

const ended = () => new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
const partial = () => new CliError(ErrCode.CONFLICT, REASONS.partial, { partial: true });
const unknown = () => new CliError(ErrCode.INTERNAL, REASONS.unknown, { unknown: true });

function repeat(held: PromptResult, { answers }: AnswerRequest): false {
  if (held.state === "partial") throw partial();
  if (JSON.stringify(held.answers) !== JSON.stringify(answers)) throw new CliError(ErrCode.CONFLICT, REASONS.confirmed);
  if (held.state === "unknown") throw unknown();
  return false;
}

/** The review comes after the last question. */
const pageOf = (dialog: Dialog): number => (dialog.kind === "review" ? dialog.total : dialog.index);

interface Look extends PromptMatch {
  at: number;
}

/** One answer on its way, under the send lock. */
class Answering {
  private touched = false;
  /** The question that our own keys reached. */
  private page = 0;
  private readonly deadline = Date.now() + TOTAL_MS;

  constructor(private readonly target: InputTarget, private readonly request: AnswerRequest) {}

  run(): void {
    this.lookUntouched();
    sleepSync(SECOND_LOOK_MS);
    this.lookUntouched();
    try {
      this.pressUntilLast();
    } catch (error) {
      if (this.save(this.touched ? "partial" : null)) return;
      throw this.touched ? partial() : error;
    }
    // From here on the result is `unknown` until a hook confirms it: also a key that failed
    // can have arrived.
    try {
      sendRawKeys(this.target.handle, "Enter");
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
    const match = matchPrompt(readOpenPromptsSync(handle, createdAt), screen, provider);
    if (typeof match === "string") throw new CliError(ErrCode.CONFLICT, match);
    if (match.record.id !== this.request.id) throw new CliError(ErrCode.CONFLICT, "the terminal shows another question now");
    return { ...match, at };
  }

  private lookUntouched(): void {
    const { questions, dialog } = this.look();
    checkAnswers(questions, this.request.answers);
    if (!isUntouched(dialog)) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
  }

  private nextStep({ dialog, questions }: Look): DialogStep {
    const isBegun = pageOf(dialog) !== this.page || (!this.touched && !isUntouched(dialog));
    if (isBegun) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
    const step = nextKey(dialog, questions, this.request.answers);
    if (!step) throw new CliError(ErrCode.CONFLICT, REASONS.notShown);
    return step;
  }

  /** Each round is one key, decided from its own look. Returns when that look allows the
   *  last key, with the result already written. */
  private pressUntilLast(): void {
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
      if (step.commit) return;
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

  /** Return when a look that is young enough allows this paste. */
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
        this.page = pageOf(seen.dialog);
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

  /** The hook of the call compares what the provider took with the result, and also closes
   *  the record and sets the status. The screen proves nothing: a cancel closes the dialog too. */
  private isConfirmed(): boolean {
    const until = Date.now() + CONFIRM_WAIT_MS;
    while (Date.now() < until) {
      sleepSync(POLL_MS);
      if (this.hasProof()) return true;
    }
    return false;
  }

  /** True, and nothing written, when a hook has confirmed the answer: somebody in the
   *  terminal pressed the same last key first. */
  private save(state: PromptResult["state"] | null): boolean {
    const { id, answers } = this.request;
    const { handle, createdAt } = this.target;
    return withStateLock(handle, () => {
      if (this.hasProof()) return true;
      const session = readState(handle);
      if (session?.createdAt !== createdAt || session.status === "crashed") throw ended(); // Its prompts are deleted.
      saveResult(handle, createdAt, id, state && { id, answers, state });
      return false;
    });
  }

  private hasProof(): boolean {
    return readResultsSync(this.target.handle).some(({ id, state }) => id === this.request.id && state === "confirmed");
  }
}
