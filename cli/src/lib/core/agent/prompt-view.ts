/** Which recorded prompt is on the screen, and whether Chat can answer it. The state file
 *  does not know: with two agents that ask, it has the last hook, and the screen the first.
 *
 *  Pure. The app server shows with it what `yaco agent answer` accepts.
 *  -> See: `doc/main/cli/prompts.md#which-prompt`. */

import type { OpenPrompts, PromptQuestion, PromptRecord, PromptResult } from "./prompts.ts";
import { questionsOf, QUESTION_TOOLS } from "./prompts.ts";
import { isUntouched, readDialog, showsQuestions, type Dialog } from "./providers/dialog.ts";

export interface PromptMatch {
  record: PromptRecord;
  questions: PromptQuestion[];
  dialog: Dialog;
}

/** What Chat shows. */
export interface PromptView {
  /** The prompt; absent when it is not known which one the screen shows. */
  id?: string;
  questions?: PromptQuestion[];
  agentType?: string;
  answerable: boolean;
  /** Why Chat cannot answer. */
  reason?: string;
  /** What the user must know before the answer. */
  note?: string;
}

/** At its end Codex closes the dialog itself, and a key would go to what comes next. */
const MIN_SECONDS_LEFT = 3;

const secondsLeft = (dialog: Dialog) => (dialog.kind === "question" ? dialog.secondsLeft : null);

/** Also when a narrow terminal cuts the time off. */
function isExpiring(dialog: Dialog): boolean {
  const left = secondsLeft(dialog);
  return left !== null && !(left >= MIN_SECONDS_LEFT);
}

export const REASONS = {
  unknown: "Not confirmed. Check Terminal.",
  partial: "Part of the answer is in Terminal. Finish it there.",
  confirmed: "Already answered.",
  begun: "Somebody began to answer in Terminal. Finish it there.",
  notShown: "The terminal does not show this question in a form that Chat can check.",
  uncertain: "It is not certain which question the terminal shows.",
  notRecorded: "Chat does not know what the terminal asks.",
  notAQuestion: "Chat cannot answer a permission request.",
  sameText: "Two questions have the same text. Answer them in Terminal.",
  subagent: "A subagent asks. Answer it in Terminal.",
  expiring: "The agent soon goes on without an answer. Answer it in Terminal.",
} as const;

const recordQuestions = (record: PromptRecord): PromptQuestion[] | null =>
  QUESTION_TOOLS.has(record.tool) ? questionsOf(record.input) : null;

/** The one open prompt that the screen shows, or why there is none. */
export function matchPrompt({ open, complete }: OpenPrompts, rawScreen: string, providerId: string): PromptMatch | string {
  if (open.length === 0 && complete) return REASONS.notRecorded;
  // Each other prompt could be the one on the screen.
  if (!complete || open.some((record) => record.terminalOnly)) return REASONS.uncertain;
  const dialog = readDialog(rawScreen, providerId);
  const matches = open.flatMap((record) => {
    const questions = recordQuestions(record);
    return dialog && questions && showsQuestions(dialog, questions) ? [{ record, questions, dialog }] : [];
  });
  // How a TUI names the subagent of a question was never seen, so it cannot be compared.
  if (matches.length === 1) {
    // Claude reports the answers by the text of the question.
    if (new Set(matches[0]!.questions.map(({ question }) => question)).size < matches[0]!.questions.length) return REASONS.sameText;
    if (matches[0]!.record.agentType !== undefined) return REASONS.subagent;
    return isExpiring(matches[0]!.dialog) ? REASONS.expiring : matches[0]!;
  }
  if (matches.length > 1) return REASONS.uncertain;
  return open.length === 1 && !recordQuestions(open[0]!) ? REASONS.notAQuestion : REASONS.notShown;
}

export function viewPrompt(prompts: OpenPrompts, results: PromptResult[], rawScreen: string, providerId: string): PromptView {
  const match = matchPrompt(prompts, rawScreen, providerId);
  const record = typeof match !== "string" ? match.record : prompts.open.length === 1 && prompts.complete ? prompts.open[0]! : null;
  const result = results.find((held) => held.id === record?.id);
  const reason = result ? REASONS[result.state]
    : typeof match === "string" ? match
    : isUntouched(match.dialog) ? undefined : REASONS.begun;
  const questions = record && recordQuestions(record);
  const left = typeof match === "string" ? null : secondsLeft(match.dialog);
  return {
    ...(record ? { id: record.id } : {}),
    ...(questions ? { questions } : {}),
    ...(record?.agentType ? { agentType: record.agentType } : {}),
    answerable: reason === undefined,
    ...(reason ? { reason } : {}),
    ...(left === null ? {} : { note: `The agent goes on without an answer in ${left} s.` }),
  };
}
