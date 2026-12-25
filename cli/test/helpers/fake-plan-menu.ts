/** The menu that Codex opens after a plan, as recorded at 80 columns. */
export class FakePlanMenu {
  keys: string[] = [];
  /** `implement`, `clear` or `stay`. */
  taken: string | null = null;
  cursor = 0;
  width = 80;
  readonly plan: string;

  constructor(plan: string) {
    this.plan = plan;
  }

  get open() { return this.taken === null; }

  press(key: string): void {
    this.keys.push(key);
    if (!this.open) return;
    const rows = ["implement", "clear", "stay"];
    if (key === "Down") this.cursor = Math.min(2, this.cursor + 1);
    else if (key === "Up") this.cursor = Math.max(0, this.cursor - 1);
    else if (key === "Escape") this.taken = "stay";
    else if (key === "Enter") this.taken = rows[this.cursor]!;
    else if (/^[123]$/.test(key)) this.taken = rows[Number(key) - 1]!;
  }

  screen(): string {
    if (!this.open) return "\x1b[1m›\x1b[0m \n\n  status";
    const rows = [
      "1. Yes, implement this plan          Switch to Default and start coding",
      "2. Yes, clear context and implement  Fresh thread with this plan",
      "3. No, stay in Plan mode             Continue planning with the model",
    ];
    return ["• Proposed Plan", "", ...this.plan.trimEnd().split("\n").map((line) => `  ${line}`), "", "  Implement this plan?", "", "",
      ...rows.map((row, i) => `${i === this.cursor ? "›" : " "} ${row}`), "", "  enter select · esc back"].join("\n");
  }
}
