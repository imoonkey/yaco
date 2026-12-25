/** The question dialogs, on recorded screens of both TUIs. */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { isUntouched, readDialog, showsQuestions, type QuestionDialog } from "../../src/lib/core/agent/providers/dialog.ts";
import { displayWidth, showsText } from "../../src/lib/core/agent/providers/screen-text.ts";
import { questionsOf, type PromptQuestion } from "../../src/lib/core/agent/prompts.ts";

const fixture = (path: string) => readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf-8");
const screen = (name: string) => fixture(`screens/dialog/${name}.ansi`);
const all = readdirSync(new URL("../fixtures/screens/dialog/", import.meta.url)).map((file) => file.replace(".ansi", ""));

/** The questions of a recorded hook, by its line. */
const hook = (provider: string, line: number): PromptQuestion[] =>
  questionsOf((JSON.parse(fixture(`prompt-hooks/${provider}-hooks.jsonl`).split("\n")[line - 1]!) as { tool_input: unknown }).tool_input)!;
const three = (provider: string) => questionsOf(JSON.parse(fixture(`prompt-hooks/${provider}-three.json`)))!;

const options = (...labels: string[]) => labels.map((label) => ({ label, description: `Use the color ${label.toLowerCase()}.` }));
const PLANNING: PromptQuestion[] = [
  { header: "Color", question: "Which color do you want?", multiSelect: false, options: options("Red", "Blue") },
  { header: "Size", question: "Which size do you want?", multiSelect: false, options: options("Small", "Large") },
];
const EXPIRING: PromptQuestion[] = [{
  header: "Color", question: "Which color do you want?", multiSelect: false,
  options: [{ label: "Red", description: "Warm color" }, { label: "Green", description: "Calm color" }],
}];

/** Which questions each recorded screen shows. Every other screen is no question dialog. */
const SHOWN: [name: string, questions: PromptQuestion[]][] = [
  ...["claude-single-open", "claude-single-down4", "claude-single-text", "claude-single-typed-digit"].map((n) => [n, hook("claude", 1)] as [string, PromptQuestion[]]),
  ...["claude-multi-open", "claude-multi-mid", "claude-multi-text"].map((n) => [n, hook("claude", 10)] as [string, PromptQuestion[]]),
  ...["claude-several-1", "claude-several-2", "claude-several-review"].map((n) => [n, hook("claude", 15)] as [string, PromptQuestion[]]),
  ["claude-text-long-narrow", hook("claude", 64)],
  ...["claude-preview-wide", "claude-preview-narrow"].map((n) => [n, hook("claude", 39)] as [string, PromptQuestion[]]),
  ...["claude-several-multi-first", "claude-several-next-row"].map((n) => [n, hook("claude", 81)] as [string, PromptQuestion[]]),
  ...["claude-planning-wide", "claude-planning-narrow"].map((n) => [n, PLANNING] as [string, PromptQuestion[]]),
  ["codex-single-open", hook("codex", 1)],
  ["codex-single-notes", hook("codex", 3)],
  ...["codex-several-1", "codex-several-2"].map((n) => [n, hook("codex", 5)] as [string, PromptQuestion[]]),
  ...["codex-expiring-narrow", "codex-expiring-wide"].map((n) => [n, EXPIRING] as [string, PromptQuestion[]]),
  ["codex-single-narrow", hook("codex", 24)],
  ["codex-text-long-narrow", hook("codex", 32)],
  ...all.filter((n) => n.includes("-three-")).map((n) => [n, three(n.split("-")[0]!)] as [string, PromptQuestion[]]),
];
const RECORDED: Record<string, PromptQuestion[][]> = {
  claude: [...[1, 6, 10, 15, 39, 64, 81].map((line) => hook("claude", line)), three("claude"), PLANNING],
  codex: [...[1, 3, 5, 24, 32].map((line) => hook("codex", line)), three("codex"), EXPIRING],
};
const provider = (name: string) => name.split("-")[0]!;
const read = (name: string) => readDialog(screen(name), provider(name));

describe("a recorded screen", () => {
  it.each(SHOWN)("%s shows its own questions and no others", (name, questions) => {
    const dialog = read(name);
    expect(dialog).not.toBeNull();
    const matching = RECORDED[provider(name)]!.filter((other) => showsQuestions(dialog!, other));
    expect(matching).toContainEqual(questions);
    // The first question of two recorded calls can be the same.
    const at = dialog!.kind === "question" ? dialog!.index : 0;
    for (const other of matching) expect(other[at]).toEqual(questions[at]);
  });

  it.each(all.filter((name) => !SHOWN.some(([shown]) => shown === name)))("%s is no question that Chat can answer", (name) => {
    expect(read(name)).toBeNull();
  });

  it.each(SHOWN.map(([name]) => name))("%s is not read when one line of it changes", (name) => {
    const raw = screen(name).trimEnd().split("\n");
    const title = raw.findLastIndex((line) => /Ask|Question \d/.test(line.replace(/\x1b\[[\d;]*m/g, "")));
    for (let i = title; i < raw.length; i++) {
      const plain = raw[i]!.replace(/\x1b\[[\d;]*m/g, "").trim();
      if (plain === "" || /^─+$/.test(plain)) continue;
      const changed = [...raw];
      changed[i] = `x${raw[i]}`; // A line that starts further left than each line of a dialog.
      expect(readDialog(changed.join("\n"), provider(name)), plain).toBeNull();
    }
  });

  it.each(SHOWN)("%s does not match a question with another word", (name, questions) => {
    const dialog = read(name)!;
    if (dialog.kind === "review") return;
    const change = (edit: (question: PromptQuestion) => void) => {
      const copy = structuredClone(questions);
      edit(copy[dialog.index]!);
      return copy;
    };
    const edits: ((question: PromptQuestion) => void)[] = [
      (q) => { q.question += "!"; },
      (q) => { q.question = q.question.replace(/^(.)/, "$1 "); },
      (q) => { q.options[0]!.label += "s"; },
      (q) => { q.options[1]!.description += "s"; },
      (q) => { q.options[1]!.description = ""; },
      (q) => { q.options.reverse(); },
      (q) => { q.options.pop(); },
      (q) => { q.multiSelect = !q.multiSelect; },
    ];
    for (const edit of edits) expect(showsQuestions(dialog, change(edit)), String(edit)).toBe(false);
    expect(showsQuestions(dialog, [...questions, questions[0]!])).toBe(false);
  });
});

describe("what a dialog holds", () => {
  const question = (name: string) => read(name) as QuestionDialog;

  it("the rows, the checks and the text of a multi select", () => {
    expect(question("claude-multi-open")).toMatchObject({ multi: true, cursor: 0, text: null, textChecked: false });
    expect(question("claude-multi-mid").options.map((o) => o.checked)).toEqual([false, false, true]);
    expect(question("claude-multi-text")).toMatchObject({ cursor: 3, textChecked: true, text: { rows: ["my kiwi"] } });
    expect(question("claude-several-next-row").cursor).toBe(3);
  });

  it("the place in several questions", () => {
    expect(question("claude-several-1")).toMatchObject({ index: 0, total: 2, answered: 0 });
    expect(question("claude-several-2")).toMatchObject({ index: 1, total: 2, answered: 1 });
    expect(question("claude-three-2-checked-narrow")).toMatchObject({ index: 1, total: 3, answered: 1 });
    expect(question("codex-several-2")).toMatchObject({ index: 1, total: 3, answered: 1 });
  });

  it.each(["claude-three-1-text-narrow", "claude-three-1-text-wide", "codex-three-1-text-narrow", "codex-three-1-text-wide"])("the whole text in %s", (name) => {
    const text = question(name).text!;
    const typed = "my own 布局 text that is long enough to wrap on a narrow phone screen, yes\nsecond line";
    expect(showsText(text, typed)).toBe(true);
    expect(showsText(text, typed.replace("phone", "phones"))).toBe(false);
    if (name.endsWith("wide")) expect(showsText(text, typed.replace("\n", " "))).toBe(false);
  });

  it("a long note that scrolls does not show its whole text", () => {
    const words = Array.from({ length: 75 }, (_, i) => `word${i}`).join(" ");
    expect(showsText(question("codex-text-long-narrow").text!, words)).toBe(false);
  });

  it("a multi select with a row that has no checkbox is not known", () => {
    const shown = screen("claude-multi-open");
    expect(readDialog(shown, "claude")).toMatchObject({ multi: true });
    const changed = shown.replace(/\[ \] /, "");
    expect(changed).not.toBe(shown);
    expect(readDialog(changed, "claude")).toBeNull();
  });

  it("the time that Codex still waits", () => {
    expect(question("codex-single-open").secondsLeft).toBeNull();
    expect(question("codex-expiring-wide").secondsLeft).toBeGreaterThan(0);
    expect(question("codex-expiring-narrow").secondsLeft).toBeNaN();
    expect((readDialog(screen("codex-expiring-wide").replace(/in \d+s/, "in 1m 00s"), "codex") as QuestionDialog).secondsLeft).toBe(60);
    const other = screen("codex-expiring-wide").replace("auto-resolves", "asks again");
    expect(readDialog(other, "codex")).toBeNull();
    expect(readDialog(screen("codex-expiring-wide").replace(/resolves in \d+s/, "resolve"), "codex")).toBeNull();
  });

  it("the review has each answer", () => {
    for (const width of ["narrow", "wide"]) {
      const review = read(`claude-three-review-${width}`)!;
      expect(review).toMatchObject({ kind: "review", cursor: 0, headers: ["Layout", "Extras", "Size"] });
      if (review.kind !== "review") throw new Error("no review");
      expect(showsText(review.answers[1]!, "Lid, my kiwi")).toBe(true);
      expect(showsText(review.answers[2]!, "Large")).toBe(true);
    }
  });

  it("a button that does not fit the number of questions is not read", () => {
    expect(readDialog(screen("claude-three-2-next-wide").replace("Next", "Submit"), "claude")).toBeNull();
    expect(readDialog(screen("claude-multi-open").replace("Submit", "Next"), "claude")).toBeNull();
  });

  it("an unknown hint in the footer is not read", () => {
    expect(readDialog(screen("claude-single-open").replace("enter to select", "enter to select all"), "claude")).toBeNull();
    expect(readDialog(screen("codex-single-open").replace("to submit answer", "to approve"), "codex")).toBeNull();
  });

  it("a checked text row without text is not untouched", () => {
    const dialog = question("claude-multi-open");
    expect(isUntouched(dialog)).toBe(true);
    expect(isUntouched({ ...dialog, textChecked: true })).toBe(false);
  });

  it("only a dialog that nobody began is untouched", () => {
    const untouched = SHOWN.map(([name]) => name).filter((name) => isUntouched(read(name)!));
    expect(untouched.sort()).toEqual([
      "claude-multi-open", "claude-planning-narrow", "claude-planning-wide", "claude-preview-narrow", "claude-preview-wide", "claude-several-1", "claude-single-down4",
      "claude-single-open", "claude-three-1-narrow", "claude-three-1-wide", "codex-expiring-narrow", "codex-expiring-wide", "codex-several-1", "codex-single-narrow",
      "codex-single-open", "codex-three-1-narrow", "codex-three-1-wide",
    ]);
  });
});

it.each(["  Warning", "  other.md", "  Warning\n  other.md"])("other rows below the path of a plan are not skipped: %j", (rows) => {
  const path = /^.*Planning:.*\n/m;
  expect(readDialog(screen("claude-planning-wide").replace(path, (line) => `${line}${rows}\n`), "claude")).toBeNull();
});

describe("text in rows", () => {
  it("a space counts, but for the one at the end of a full row", () => {
    expect(showsText({ rows: ["rm -rf /tmp/a b"], limit: 40 }, "rm -rf /tmp/ab")).toBe(false);
    expect(showsText({ rows: ["one two", "three"], limit: 10 }, "one two three")).toBe(true);
    expect(showsText({ rows: ["one two", " three"], limit: 10 }, "one two three")).toBe(true);
    expect(showsText({ rows: ["one two", " three"], limit: 30 }, "one two three")).toBe(false);
    expect(showsText({ rows: ["one two", " three"], limit: 10 }, "one two  three")).toBe(false);
    expect(showsText({ rows: ["one two", "three"], limit: 10 }, "one twothree")).toBe(false);
    expect(showsText({ rows: ["one twoooo", "three"], limit: 10 }, "one twoooothree")).toBe(true);
    expect(showsText({ rows: ["one two-", "three"], limit: 10 }, "one two-three")).toBe(true);
    expect(showsText({ rows: ["布局布局", "布局"], limit: 9 }, "布局布局布局")).toBe(true);
    expect(showsText({ rows: ["one two", "three"], limit: 30 }, "one two three")).toBe(false);
    expect(showsText({ rows: ["one two", "three"], limit: 10 }, "one two  three")).toBe(false);
    expect(showsText({ rows: ["one", "two"], limit: 30 }, `one${" ".repeat(100)}two`)).toBe(false);
  });

  it("Chinese characters and emoji take two columns", () => {
    expect(displayWidth("布局 a✅é")).toBe(9);
  });
});
