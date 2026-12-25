/** A terminal that shows a permission dialog and takes keys as the real TUIs do. Its
 *  screens have the grammar of the recorded ones. */

import type { PromptPermission } from "../../src/lib/core/agent/prompts.ts";
import { wrap } from "./fake-dialog.ts";

export type CallPermission = Exclude<PromptPermission, { kind: "plan" | "patch" }>;

export type Taken = "once" | "always" | "denied";

export class FakePermission {
  /** What reached the terminal. */
  keys: string[] = [];
  taken: Taken | null = null;
  cursor = 0;
  /** Claude in its fullscreen renderer, while its user reads further up. */
  isScrolledUp = false;
  readonly provider: "claude" | "codex";
  readonly permission: CallPermission;
  readonly agentType?: string;
  /** A real TUI draws again when its terminal changes its size. */
  width: number;

  constructor(provider: "claude" | "codex", permission: CallPermission, { agentType, width = 120 }: { agentType?: string; width?: number } = {}) {
    this.provider = provider;
    this.permission = permission;
    this.agentType = agentType;
    this.width = width;
  }

  get open() { return this.taken === null; }

  press(key: string): void {
    this.keys.push(key);
    if (!this.open) return;
    const rows: Taken[] = ["once", "always", "denied"];
    if (key === "Down") this.cursor = Math.min(2, this.cursor + 1);
    else if (key === "PageUp") this.isScrolledUp = this.provider === "claude";
    else if (key === "C-End") this.isScrolledUp = false;
    else if (key === "Up") this.cursor = Math.max(0, this.cursor - 1);
    else if (key === "Escape") this.taken = "denied";
    else if (key === "Enter") this.taken = rows[this.cursor]!;
    else if (key === (this.provider === "claude" ? "1" : "y")) this.taken = "once";
    else if (/^[23]$/.test(key)) this.taken = rows[Number(key) - 1]!;
  }

  /** The tool and the input of its call. */
  get call(): { tool: string; input: Record<string, unknown> } {
    const { permission } = this;
    if (permission.kind === "write") return { tool: "Write", input: { file_path: permission.path, content: permission.content } };
    if (permission.kind === "edit") {
      return { tool: "Edit", input: { file_path: permission.path, old_string: permission.before, new_string: permission.after, replace_all: false } };
    }
    const { command, description } = permission;
    return { tool: "Bash", input: { command, description, ...(this.provider === "codex" ? { sandbox_permissions: "require_escalated" } : {}) } };
  }

  screen(): string {
    const rule = "─".repeat(this.width);
    if (!this.open) return `${rule}\n${this.provider === "codex" ? "\x1b[1m›\x1b[0m " : "❯ "}\n${rule}\n  status`;
    if (this.isScrolledUp) return `old text\n  Waiting for your answer (ctrl+end) ↓\n${rule}`;
    return this.provider === "claude" ? this.claude(rule) : this.codex();
  }

  private rows(start: string, mark: string, texts: string[]): string[] {
    return texts.flatMap((text, i) => {
      const indent = start.length + 5;
      return wrap(text, this.width - indent - 1, indent).map((row, n) => (n === 0 ? `${start}${i === this.cursor ? mark : " "} ${i + 1}. ${row}` : row));
    });
  }

  private claude(rule: string): string {
    const { permission } = this;
    const frame = "╌".repeat(this.width);
    const name = { command: "Bash command", write: "Create file", edit: "Edit file" }[permission.kind];
    const file = permission.kind === "command" ? "" : permission.path.split("/").at(-1)!;
    const block = (text: string) => {
      const wrapAt = (width: number) => text.split("\n").flatMap((line) => wrap(line, width, 0));
      const isBarred = wrapAt(this.width - 2).length > 1;
      const rows = wrapAt(this.width - (isBarred ? 4 : 2));
      return rows.map((row) => (isBarred ? ` │ ${row}` : ` ${row}`));
    };
    const lines = (sign: string, text: string) => text.split("\n").map((line, i) => ` ${i + 1} ${sign}${line}`);
    const content = permission.kind === "command" ? block(permission.command)
      : permission.kind === "write" ? lines("", permission.content.replace(/\n$/, ""))
      : [...lines("-", permission.before), ...lines("+", permission.after)];
    const question = { command: "Do you want to proceed?", write: `Do you want to create ${file}?`, edit: `Do you want to make this edit to ${file}?` }[permission.kind];
    return [
      "old text", rule, ` ${name}${this.agentType ? ` · from the ${this.agentType} agent` : ""}`,
      ...(permission.kind === "command" ? block(permission.description ?? "Run shell command") : [` ${file}`]), "",
      frame, ...content, frame, "", ` ${question}`,
      ...this.rows(" ", "❯", ["Yes", "Yes, and always allow access to /tmp from this project", "No"]), "",
      " tab to amend · esc to cancel", rule,
    ].join("\n");
  }

  private codex(): string {
    const { permission } = this;
    if (permission.kind !== "command") throw new Error("Codex shows a file change in another form");
    const block = (text: string) => text.split("\n").flatMap((line) => wrap(line, this.width - 3, 0)).map((row) => `  ${row}`);
    return [
      "› an old message".padEnd(this.width), "", ...block("Would you like to run the following command?"), "",
      ...(this.agentType ? ["  Thread: /root/one", ""] : []), "  Environment: local".padEnd(this.width), "",
      ...(permission.description ? [...block(`Reason: ${permission.description}`), ""] : []),
      ...block(`$ ${permission.command}`), "", "",
      ...this.rows("", "›", ["Yes, proceed (y)", "Yes, and don't ask again for commands that start with `x` (p)", "No, and tell Codex what to do differently (esc)"]), "",
      ...block(`Press enter to confirm or esc to cancel${this.agentType ? " or o to open thread" : ""}`),
    ].join("\n");
  }
}
