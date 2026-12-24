/** A terminal that shows a question dialog and takes keys as the real TUIs do. Its
 *  screens have the grammar of the recorded ones: the parser must read each of them. */

import type { PromptQuestion } from "../../src/lib/core/agent/prompts.ts";

/** Words in rows of at most `width` columns; only the first row has no indent. */
export function wrap(text: string, width: number, indent: number): string[] {
  const rows: string[] = [];
  for (const word of text.split(" ")) {
    const row = rows.at(-1);
    if (row !== undefined && row.length + 1 + word.length <= width) rows[rows.length - 1] = `${row} ${word}`;
    else rows.push(word);
  }
  return rows.map((row, i) => (i === 0 ? row : " ".repeat(indent) + row));
}

export class FakeDialog {
  index = 0;
  cursor = 0;
  open = true;
  notes = false;
  /** What reached the terminal. */
  keys: string[] = [];
  chosen: { options: number[]; text: string }[];
  submitted: string[] | null = null;
  readonly provider: "claude" | "codex";
  readonly questions: PromptQuestion[];

  /** A real TUI draws again when its terminal changes its size. */
  width: number;

  constructor(provider: "claude" | "codex", questions: PromptQuestion[], width = 120) {
    this.width = width;
    this.provider = provider;
    this.questions = questions;
    this.chosen = questions.map(() => ({ options: [], text: "" }));
  }

  private get rule() { return "─".repeat(this.width); }
  private get question() { return this.questions[this.index]!; }
  private get textRow() { return this.question.options.length; }

  press(key: string): void {
    this.keys.push(key);
    if (!this.open) return;
    const isReview = this.index === this.questions.length;
    const last = isReview ? 1 : this.textRow + (this.question.multiSelect ? 1 : 0);
    if (key === "Down") this.cursor = Math.min(last, this.cursor + 1);
    else if (key === "Up") this.cursor = Math.max(0, this.cursor - 1);
    else if (key === "Tab") this.notes = !this.notes;
    else if (key === "Space") this.toggle(this.cursor);
    else if (key === "Enter") this.enter(isReview);
    else throw new Error(`unexpected key ${key}`);
  }

  paste(text: string): void {
    this.keys.push("paste");
    if (this.open) this.chosen[this.index]!.text += text;
  }

  private toggle(row: number): void {
    const { options } = this.chosen[this.index]!;
    this.chosen[this.index]!.options = options.includes(row) ? options.filter((o) => o !== row) : [...options, row].sort();
  }

  private enter(isReview: boolean): void {
    if (isReview) return this.submit();
    if (!this.question.multiSelect && this.cursor < this.textRow) this.chosen[this.index]!.options = [this.cursor];
    this.index++;
    this.cursor = 0;
    this.notes = false;
    if (this.index === this.questions.length && (this.provider === "codex" || this.questions.length === 1)) this.submit();
  }

  private submit(): void {
    this.open = false;
    this.submitted = this.chosen.map((_, i) => this.answerText(i));
  }

  /** The input of the tool call: Codex gives each question an id. */
  get input(): object {
    return { questions: this.provider === "codex" ? this.questions.map((q) => ({ id: q.header, ...q })) : this.questions };
  }

  /** What the tool gives back after the last key. */
  get response(): unknown {
    if (this.provider === "claude") return { answers: Object.fromEntries(this.questions.map((q, i) => [q.question, this.answerText(i)])) };
    return JSON.stringify({ answers: Object.fromEntries(this.questions.map((q, i) => {
      const { text } = this.chosen[i]!;
      return [q.header, { answers: text ? ["None of the above", `user_note: ${text}`] : [this.answerText(i)] }];
    })) });
  }

  private answerText(i: number): string {
    const { options, text } = this.chosen[i]!;
    return [...options.map((o) => this.questions[i]!.options[o]!.label), ...(text ? [text] : [])].join(", ");
  }

  screen(): string {
    if (!this.open) return `${this.rule}\n❯ \n${this.rule}\n  status`.replace("❯ ", this.provider === "codex" ? "\x1b[1m›\x1b[0m " : "❯ ");
    return this.provider === "claude" ? this.claude() : this.codex();
  }

  private claude(): string {
    const hasAnswer = (i: number) => this.answerText(i) !== "";
    const tab = (name: string, isCurrent: boolean) => (isCurrent ? `\x1b[7m ${name} \x1b[0m` : ` ${name} `);
    const title = this.questions.length === 1 ? `Ask · ${this.questions[0]!.header}`
      : `Ask ${[...this.questions.map((q, i) => tab(`${q.header}${hasAnswer(i) ? " ✔" : ""}`, i === this.index)), tab("Submit", this.index === this.questions.length)].join(" ")}`;
    const mark = (row: number) => (row === this.cursor ? "❯" : " ");
    const switching = this.questions.length > 1 ? "←/→ to switch · " : "";
    const frame = (body: string[], hint: string) =>
      ["old text", this.rule, `  ${title}`, "", ...body, "",
        ...wrap(`↑/↓ to navigate · ${switching}${hint} · esc to cancel`, this.width - 2, 2).map((row, i) => (i === 0 ? `  ${row}` : row)), this.rule].join("\n");
    if (this.index === this.questions.length) {
      const column = Math.max(...this.questions.map((q) => q.header.length)) + 3;
      const answers = this.questions.flatMap((q, i) => {
        const [first, ...others] = this.answerText(i).split("\n");
        return [`  ${`${q.header}:`.padEnd(column)}${first}`, ...others.map((line) => `  ${" ".repeat(column)}${line}`)];
      });
      return frame([...answers, "", `  ${mark(0)} 1. Submit answers`, `  ${mark(1)} 2. Cancel`], "enter to select");
    }
    const { multiSelect, options, question } = this.question;
    const chosen = this.chosen[this.index]!;
    const box = (checked: boolean) => (multiSelect ? `[${checked ? "✔" : " "}] ` : "");
    const indent = " ".repeat(multiSelect ? 11 : 7);
    const [first, ...others] = (chosen.text || "Type something else").split("\n");
    const hint = this.cursor < this.textRow ? (multiSelect ? "space to toggle" : "enter to select")
      : `enter to ${multiSelect ? "confirm" : "submit"}`;
    return frame([
      `  ${question}`,
      ...options.flatMap(({ label, description }, i) => [`  ${mark(i)} ${i + 1}. ${box(chosen.options.includes(i))}${label}`, `${indent}${description}`]),
      `  ${mark(this.textRow)} ${this.textRow + 1}. ${box(chosen.text !== "")}${first}`, ...others.map((line) => `${indent}${line}`),
      ...(multiSelect ? [`  ${mark(this.textRow + 1)}    ${this.questions.length === 1 ? "Submit" : "Next"}`] : []),
    ], hint);
  }

  private codexHints(...hints: string[]): string[] {
    const all = `  ${hints.join(" | ")}`;
    return all.length <= this.width ? [all] : [`  ${hints.slice(0, -1).join(" | ")}`, `  ${hints.at(-1)!}`];
  }

  private codex(): string {
    const rows = [...this.question.options, { label: "None of the above", description: "Optionally, add details in notes (tab)" }];
    const width = Math.max(...rows.map(({ label }) => label.length)) + 2;
    const [first, ...others] = (this.chosen[this.index]!.text || "Add notes").split("\n");
    const isLast = this.index === this.questions.length - 1;
    const enter = `enter to submit ${isLast && this.questions.length > 1 ? "all" : "answer"}`;
    return [
      "› an old message", "", `  Question ${this.index + 1}/${this.questions.length} (${this.questions.length - this.index} unanswered)`,
      `  ${this.question.question}`.padEnd(this.width), "",
      ...rows.flatMap(({ label, description }, i) => {
        const [start, ...more] = wrap(description, this.width - 7 - width, 7 + width);
        return [`  ${i === this.cursor ? "›" : " "} ${i + 1}. ${label.padEnd(width)}${start}`, ...more];
      }), "",
      ...(this.notes ? [`  › ${first}`, ...others.map((line) => `    ${line}`), "", ...this.codexHints("tab or esc to clear notes", enter)]
        : this.codexHints("tab to add notes", enter, "esc to interrupt")),
    ].join("\n");
  }
}
