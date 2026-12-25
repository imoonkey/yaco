/** A question never gets a digit: in a permission dialog, 2 or 3 is "always allow". A key goes
 * out only when the screen names it, so a TUI that changes its keys gets none. -> See:
 * `doc/main/cli/prompts.md#keys` */

import type { PromptQuestion, QuestionAnswer } from "../prompts.ts";
import type { Dialog, QuestionDialog, ReviewDialog } from "./dialog.ts";
import type { PermissionDialog } from "./permission.ts";
import type { PlanDialog } from "./plan.ts";
import { showsText, type Wrapped } from "./screen-text.ts";

export type DialogKey = "Up" | "Down" | "Space" | "Tab" | "Enter" | "Escape" | PermissionDialog["allowKey"];

export type DialogStep = ({ key: DialogKey } | { paste: string }) & {
  commit: boolean;
  isDone(next: Dialog | PermissionDialog): boolean;
};

/** It does not depend on the current row: Enter would, and that row can be "always allow". */
export const permissionKey = ({ allowKey }: PermissionDialog, decision: "allow" | "deny"): DialogKey =>
  (decision === "allow" ? allowKey : "Escape");

/** Null when the plan has no such row now. */
export const otherApprovalKey = ({ other }: PlanDialog, row: string): DialogKey | null => (other?.row === row ? "1" : null);

const step = (key: DialogKey, isDone: (next: Dialog) => boolean): DialogStep => ({ key, commit: false, isDone: (next) => "kind" in next && isDone(next) });

const planOf = (next: Dialog | PermissionDialog): PlanDialog | null => ("shown" in next && next.shown.kind === "plan" ? next.shown : null);

export function refusePlanKey(plan: PlanDialog, text: string): DialogStep | null {
  const { cursor, textRow } = plan;
  if (cursor !== textRow) {
    return plan.text === null ? { key: "Down", commit: false, isDone: (next) => planOf(next)?.cursor === cursor + 1 } : null;
  }
  if (plan.text !== null && showsText(plan.text, text)) return { key: "Enter", commit: true, isDone: () => false };
  const next = nextPaste(plan.text, text);
  return next && { paste: next.paste, commit: false, isDone: (dialog) => next.isShown(planOf(dialog)?.text ?? null) };
}

export function nextKey(dialog: Dialog, questions: PromptQuestion[], answers: QuestionAnswer[]): DialogStep | null {
  return dialog.kind === "review" ? reviewKey(dialog, questions, answers) : questionKey(dialog, answers[dialog.index]!);
}

const isAt = (next: Dialog, index: number): next is QuestionDialog => next.kind === "question" && next.index === index;

function moveTo(dialog: Dialog, row: number): DialogStep {
  const down = row > dialog.cursor;
  const target = dialog.cursor + (down ? 1 : -1);
  return step(down ? "Down" : "Up", (next) =>
    next.cursor === target && (dialog.kind === "review" ? next.kind === "review" : isAt(next, dialog.index)));
}

function questionKey(dialog: QuestionDialog, goal: QuestionAnswer): DialogStep | null {
  if (dialog.answered !== dialog.index) return null;
  const textRow = dialog.options.length;

  if (dialog.multi) {
    const wrong = dialog.options.findIndex(({ checked }, i) => checked !== goal.options.includes(i));
    if (wrong !== -1) {
      if (dialog.cursor !== wrong) return moveTo(dialog, wrong);
      if (!dialog.hints.includes("space to toggle")) return null;
      return step("Space", (next) => isAt(next, dialog.index) && next.options[wrong]?.checked === !dialog.options[wrong]!.checked);
    }
  }
  if (goal.text === undefined) {
    if (dialog.text !== null || dialog.notesOpen) return null;
  } else if (dialog.text === null || !showsText(dialog.text, goal.text)) {
    return textKey(dialog, goal.text);
  }
  if (dialog.multi && dialog.textChecked !== (goal.text !== undefined)) return null;

  const row = dialog.multi ? textRow + 1 : goal.text !== undefined ? textRow : goal.options[0]!;
  return dialog.cursor === row ? enterKey(dialog, row) : moveTo(dialog, row);
}

function textKey(dialog: QuestionDialog, text: string): DialogStep | null {
  const { index, cursor } = dialog;
  const textRow = dialog.options.length;
  if (cursor !== textRow) return dialog.text === null ? moveTo(dialog, textRow) : null;
  if (dialog.headers === null && !dialog.notesOpen) {
    return dialog.hints.includes("tab to add notes") ? step("Tab", (next) => isAt(next, index) && next.notesOpen) : null;
  }
  const next = nextPaste(dialog.text, text);
  return next && { paste: next.paste, commit: false, isDone: (shown) => "kind" in shown && isAt(shown, index) && shown.cursor === cursor && next.isShown(shown.text) };
}

/** The next line: Claude folds a paste of several lines into a block. */
function nextPaste(held: Wrapped | null, text: string): { paste: string; isShown(shown: Wrapped | null): boolean } | null {
  const parts = text.match(/\n*[^\n]+/g)!;
  const shows = (shown: Wrapped | null, count: number) =>
    (count === 0 ? shown === null : shown !== null && showsText(shown, parts.slice(0, count).join("")));
  const count = parts.findIndex((_, i) => shows(held, i));
  return count === -1 ? null : { paste: parts[count]!, isShown: (shown) => shows(shown, count + 1) };
}

function enterKey(dialog: QuestionDialog, row: number): DialogStep | null {
  const isLast = dialog.index === dialog.total - 1;
  const isCodex = dialog.headers === null;
  const name = isCodex ? (isLast && dialog.total > 1 ? "enter to submit all" : "enter to submit answer")
    : dialog.multi ? "enter to confirm"
    : row === dialog.options.length ? "enter to submit" : "enter to select";
  if (!dialog.hints.includes(name)) return null;
  const commit = isCodex ? isLast : dialog.total === 1;
  const { index } = dialog;
  return {
    key: "Enter", commit,
    isDone: (next) => "kind" in next && (isLast ? next.kind === "review" : isAt(next, index + 1) && next.answered === index + 1),
  };
}

function reviewKey(dialog: ReviewDialog, questions: PromptQuestion[], answers: QuestionAnswer[]): DialogStep | null {
  const isRight = dialog.answered === dialog.total && dialog.answers.every((shown, i) => {
    const { options, text } = answers[i]!;
    const labels = options.toSorted((a, b) => a - b).map((option) => questions[i]!.options[option]!.label);
    return showsText(shown, [...labels, ...(text === undefined ? [] : [text])].join(", "));
  });
  if (!isRight || !dialog.hints.includes("enter to select")) return null;
  return dialog.cursor === 0 ? { key: "Enter", commit: true, isDone: () => false } : moveTo(dialog, 0);
}
