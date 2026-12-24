/** What stops an answer: a dialog that is not on its way, or a key that the footer does not
 *  name. The whole way is in `agent/answer.test.ts`. */

import { describe, expect, it } from "vitest";
import { nextKey } from "../../src/lib/core/agent/providers/dialog-keys.ts";
import { readDialog, type QuestionDialog, type ReviewDialog } from "../../src/lib/core/agent/providers/dialog.ts";
import type { PromptQuestion, QuestionAnswer } from "../../src/lib/core/agent/prompts.ts";
import { FakeDialog } from "../helpers/fake-dialog.ts";

const question = (header: string, multiSelect = false): PromptQuestion => ({
  header, question: `Which ${header}?`, options: ["One", "Two"].map((label) => ({ label, description: "d" })), multiSelect,
});
const QUESTIONS = [question("A"), question("B", true)];
const ANSWERS: QuestionAnswer[] = [{ options: [0] }, { options: [1], text: "x" }];

/** The dialog after these keys; `x` is a paste. */
function after(...keys: string[]) {
  const tui = new FakeDialog("claude", QUESTIONS);
  for (const key of keys) key === "x" ? tui.paste("x") : tui.press(key);
  return readDialog(tui.screen(), "claude")!;
}
const next = (dialog: ReturnType<typeof after>) => nextKey(dialog, QUESTIONS, ANSWERS);

describe("no key", () => {
  it.each([
    ["Enter", () => after()],
    ["Space", () => after("Enter", "Down")],
    ["Enter", () => after("Enter", "Down", "Space", "Down", "x", "Down")],
    ["Enter", () => after("Enter", "Down", "Space", "Down", "x", "Down", "Enter")],
  ])("%s when the footer does not name it", (key, dialog) => {
    expect(next(dialog())).toMatchObject({ key });
    expect(next({ ...dialog(), hints: ["esc to cancel"] })).toBeNull();
  });

  it("when another question has an answer already, or this one is out of turn", () => {
    const dialog = after("Enter") as QuestionDialog;
    expect(next(dialog)).not.toBeNull();
    for (const answered of [0, 2]) expect(next({ ...dialog, answered })).toBeNull();
  });

  it("when the field holds another text", () => {
    const dialog = after("Enter", "Down", "Space", "Down", "x") as QuestionDialog;
    expect(next(dialog)).toMatchObject({ key: "Down" });
    expect(next({ ...dialog, text: { rows: ["y"], limit: 90 } })).toBeNull();
    expect(next({ ...dialog, textChecked: false })).toBeNull();
  });

  it("when the review shows another answer, or lacks one", () => {
    const review = after("Enter", "Down", "Space", "Down", "x", "Down", "Enter") as ReviewDialog;
    expect(next(review)).toMatchObject({ key: "Enter", commit: true });
    expect(next({ ...review, answers: [{ rows: ["Two"], limit: 90 }, review.answers[1]!] })).toBeNull();
    expect(next({ ...review, answered: 1 })).toBeNull();
  });
});
