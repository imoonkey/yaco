/** `yaco agent answer <name> --stdin` — answer the question that a session shows.
 *
 *  An answer is for one prompt, by its id. Each key needs a fresh screen that shows this
 *  prompt, word for word, and no other record that could be meant. A result is written
 *  before the last key and never sent again: a retry after a lost response gets it.
 *  -> See: `doc/main/cli/prompts.md#answer`. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { withOpenPrompts } from "../../lib/core/agent/hook-event.ts";
import { setStatus, validateName } from "../../lib/core/agent/model.ts";
import { deleteOpenRecords, readOpenPromptsSync, readResultsSync, saveResult } from "../../lib/core/agent/prompt-store.ts";
import type { PromptQuestion, PromptResult, QuestionAnswer } from "../../lib/core/agent/prompts.ts";
import { matchPrompt, REASONS, type PromptMatch } from "../../lib/core/agent/prompt-view.ts";
import { isPlaceholderText, isUntouched, readDialog, showsQuestions } from "../../lib/core/agent/providers/dialog.ts";
import { nextKey, type DialogStep } from "../../lib/core/agent/providers/dialog-keys.ts";
import { inputBoxOpen } from "../../lib/core/agent/providers/input-box.ts";
import { readState, updateState } from "../../lib/core/agent/session-state.ts";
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
const CLOSE_WAIT_MS = 2000;
const POLL_MS = 20;
/** At its end Codex closes the dialog itself, and that looks as if the answer was taken. */
const MIN_SECONDS_LEFT = 3;
/** Less than a caller waits before it stops this process. */
const TOTAL_MS = 20_000;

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
  // The screen does not show spaces at the end of a line.
  const typed = text.replace(/ +$/gm, "").trim();
  if (!typed) throw invalid("text is empty");
  if ([...typed].length > MAX_TEXT_CHARS) throw invalid(`text is longer than ${MAX_TEXT_CHARS} characters`);
  if (HIDDEN_CHARACTER.test(typed)) throw invalid("text has a character that does not show");
  if (isPlaceholderText(typed)) throw invalid("the terminal shows this text in an empty field; use other words");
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

const partial = () => new CliError(ErrCode.CONFLICT, REASONS.partial, { partial: true });
const unknown = () => new CliError(ErrCode.INTERNAL, REASONS.unknown, { unknown: true });

function repeat(held: PromptResult, { answers }: AnswerRequest): false {
  if (held.state === "partial") throw partial();
  if (JSON.stringify(held.answers) !== JSON.stringify(answers)) throw new CliError(ErrCode.CONFLICT, REASONS.confirmed);
  if (held.state === "unknown") throw unknown();
  return false;
}

interface Look extends PromptMatch {
  at: number;
}

/** One answer on its way, under the send lock. */
class Answering {
  private touched = false;
  private readonly deadline = Date.now() + TOTAL_MS;

  constructor(private readonly target: InputTarget, private readonly request: AnswerRequest) {}

  run(): void {
    this.lookUntouched();
    sleepSync(SECOND_LOOK_MS);
    const questions = this.lookUntouched();
    try {
      this.pressUntilLast();
    } catch (error) {
      this.save(this.touched ? "partial" : null);
      throw this.touched ? partial() : error;
    }
    // From here on the result is `unknown` until the dialog is seen to close: also a key
    // that failed can have arrived.
    try {
      sendRawKeys(this.target.handle, "Enter");
      if (!this.waitUntilClosed(questions)) throw unknown();
    } catch {
      throw unknown();
    }
    this.confirm();
  }

  private look(): Look {
    const at = Date.now();
    const screen = captureScreen(this.target.handle);
    // After the screen: the hook of a dialog comes before its first paint.
    const { handle, createdAt, provider } = this.target;
    if (readState(handle)?.createdAt !== createdAt) throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
    const match = matchPrompt(readOpenPromptsSync(handle, createdAt), screen, provider);
    if (typeof match === "string") throw new CliError(ErrCode.CONFLICT, match);
    if (match.record.id !== this.request.id) throw new CliError(ErrCode.CONFLICT, "the terminal shows another question now");
    return { ...match, at };
  }

  private lookUntouched(): PromptQuestion[] {
    const { questions, dialog } = this.look();
    checkAnswers(questions, this.request.answers);
    if (!isUntouched(dialog)) throw new CliError(ErrCode.CONFLICT, REASONS.begun);
    return questions;
  }

  private nextStep({ dialog, questions }: Look): DialogStep {
    const step = nextKey(dialog, questions, this.request.answers);
    if (!step) throw new CliError(ErrCode.CONFLICT, REASONS.notShown);
    if (dialog.kind === "question" && dialog.secondsLeft !== null && dialog.secondsLeft < MIN_SECONDS_LEFT) {
      throw new CliError(ErrCode.CONFLICT, "The agent goes on without an answer now.");
    }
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
      this.touched = true;
      if ("paste" in step) pasteText(this.target.handle, [step.paste], () => this.assertFresh(seen));
      else sendRawKeys(this.target.handle, step.key);
      this.waitForEffect(step);
    }
    throw new CliError(ErrCode.CONFLICT, TOO_SLOW);
  }

  private assertFresh(seen: Look): void {
    if (Date.now() - seen.at > LOOK_MAX_AGE_MS) throw new CliError(ErrCode.CONFLICT, TOO_SLOW);
  }

  private waitForEffect(step: DialogStep): void {
    const until = Date.now() + EFFECT_WAIT_MS;
    while (true) {
      const seen = this.lookOrNull();
      if (seen && step.isDone(seen.dialog)) return;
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

  /** The hook removed the record, or the input box is back, or two looks do not show these
   *  questions: one look can fall into a repaint. */
  private waitUntilClosed(questions: PromptQuestion[]): boolean {
    const { handle, createdAt, provider } = this.target;
    const until = Date.now() + CLOSE_WAIT_MS;
    let gone = 0;
    while (Date.now() < until) {
      sleepSync(POLL_MS);
      const screen = captureScreen(handle);
      if (inputBoxOpen(screen, provider)) return true;
      if (!readOpenPromptsSync(handle, createdAt).open.some((record) => record.id === this.request.id)) return true;
      const dialog = readDialog(screen, provider);
      gone = dialog && showsQuestions(dialog, questions) ? 0 : gone + 1;
      if (gone === 2) return true;
    }
    return false;
  }

  /** The result first: it decides what a retry gets. The rest a hook does too. */
  private confirm(): void {
    const { handle, createdAt } = this.target;
    this.save("confirmed");
    try {
      updateState(this.target, (state) => {
        deleteOpenRecords(handle, readOpenPromptsSync(handle, createdAt).open.filter((record) => record.id === this.request.id));
        if (state.status !== "blocked") return null; // A hook was faster.
        // An answer always lets the turn go on.
        const next = { ...state };
        setStatus(next, "processing");
        return withOpenPrompts(next, readOpenPromptsSync(handle, createdAt).open);
      });
    } catch (error) {
      console.error(`answered, but the state of ${handle} is not updated: ${(error as Error).message}`);
    }
  }

  private save(state: PromptResult["state"] | null): void {
    const { id, answers } = this.request;
    saveResult(this.target.handle, this.target.createdAt, id, state && { id, answers, state });
  }
}
