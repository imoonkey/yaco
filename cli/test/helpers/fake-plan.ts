/** The plan dialog of Claude, with the grammar of the recorded ones. It takes keys and pastes. */

import { wrap } from "./fake-dialog.ts";

const MARKS = /^#+ |`|\*\*/g;

export class FakePlan {
  keys: string[] = [];
  /** `row <n>`, `denied`, or `refused: <text>`. */
  taken: string | null = null;
  cursor = 0;
  text = "";
  readonly plan: string;
  readonly path = "/home/user/.claude/plans/add-a-file-of-1234.md";
  width: number;

  otherRow = "Yes, and use auto mode";

  constructor(plan: string, width = 80) {
    this.plan = plan;
    this.width = width;
  }

  get open() { return this.taken === null; }
  get call() { return { tool: "ExitPlanMode", input: { plan: this.plan, planFilePath: this.path } }; }

  press(key: string): void {
    this.keys.push(key);
    if (!this.open) return;
    if (key === "Down") this.cursor = Math.min(2, this.cursor + 1);
    else if (key === "Up") this.cursor = Math.max(0, this.cursor - 1);
    else if (key === "Escape") this.taken = "denied";
    else if (key === "Enter") this.taken = this.cursor < 2 ? `row ${this.cursor + 1}` : `refused: ${this.text}`;
    else if (this.cursor < 2 && /^[12]$/.test(key)) this.taken = `row ${key}`;
  }

  paste(text: string): void {
    this.keys.push(text);
    if (this.cursor === 2) this.text += text;
  }

  screen(): string {
    const rule = "─".repeat(this.width);
    if (!this.open) return `${rule}\n❯ \n${rule}\n  status`;
    const frame = "╌".repeat(this.width);
    const mark = (row: number) => (row === this.cursor ? "❯" : " ");
    const rows = (this.text || "Tell Claude what to change").split("\n").flatMap((line) => wrap(line, this.width - 7, 6));
    return [
      rule, " Ready to code?", " Here is Claude's plan:", "",
      frame, ...this.plan.trimEnd().split("\n").flatMap((line) => wrap(line.replace(MARKS, ""), this.width - 2, 0)).map((row) => ` ${row}`.trimEnd()), frame, "",
      rule, " Would you like to proceed?", "",
      ` ${mark(0)} 1. ${this.otherRow}`, ` ${mark(1)} 2. Yes, manually approve edits`,
      ...rows.map((row, i) => (i === 0 ? ` ${mark(2)} 3. ${row.trimStart()}` : `      ${row.trimStart()}`)), "      shift+tab to approve with this feedback", "",
      " ctrl+g to edit in Vim · …file-of-1234.md · esc to cancel",
    ].join("\n");
  }
}
