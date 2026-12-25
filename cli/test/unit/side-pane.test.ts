/** Claude shows the changed files in a pane beside the conversation, on recorded screens. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripAnsi } from "../../src/lib/core/agent/model.ts";
import { readDialog } from "../../src/lib/core/agent/providers/dialog.ts";
import { inputBoxOpen } from "../../src/lib/core/agent/providers/input-box.ts";
import { permissionOf, readPermission, showsPermission } from "../../src/lib/core/agent/providers/permission.ts";
import { withoutSidePane } from "../../src/lib/core/agent/providers/screen-text.ts";

const recorded = (name: string) => readFileSync(new URL(`../fixtures/screens/side-pane/${name}.ansi`, import.meta.url), "utf-8");
const cwd = "/var/tmp/qs122/demo";

function shows(name: string, tool: string, input: Record<string, unknown>): boolean {
  const dialog = readPermission(withoutSidePane(recorded(name)), "claude");
  const permission = permissionOf(tool, input);
  return dialog !== null && permission !== null && showsPermission(dialog, permission, { cwd });
}

describe("a dialog beside the pane of changed files", () => {
  it("is a command that can be allowed, and only that command", () => {
    const description = "Run node test runner and show last three lines";
    expect(shows("claude-perm-bash", "Bash", { command: "node --test 2>&1 | tail -3", description })).toBe(true);
    expect(shows("claude-perm-bash", "Bash", { command: "node --test 2>&1 | tail -30", description })).toBe(false);
  });

  it("is an edit with lines that wrap at the pane", () => {
    const old = "  assert.deepEqual(totalByMonth(text), { '2026-01': 3 })\n})";
    const added = "\n\ntest('averageByPayee', () => {\n  const text = '2026-01-02,Shop,3\\n2026-01-03,Shop,5\\n2026-01-04,Cafe,6'\n  assert.deepEqual(averageByPayee(text), { Shop: 4, Cafe: 6 })\n})";
    const edit = (new_string: string) => shows("claude-perm-edit", "Edit", { file_path: `${cwd}/test/report.test.js`, old_string: old, new_string });
    expect(edit(old + added)).toBe(true);
    expect(edit(old + added.replace("Cafe,6", "Cafe,7"))).toBe(false);
  });

  it("is a question with its options", () => {
    const dialog = readDialog(withoutSidePane(recorded("claude-question")), "claude");
    expect(dialog).toMatchObject({ kind: "question", question: { rows: ["Which CSV separator should be used?"] } });
  });
});

describe("a screen with no pane from its first to its last row", () => {
  it("stays as it is", () => {
    const idle = recorded("claude-idle");
    expect(withoutSidePane(idle)).toBe(idle);
    expect(inputBoxOpen(idle, "claude")).toBe(true);
    expect(withoutSidePane("")).toBe("");
  });

  it("counts a wide character as two columns", () => {
    expect(stripAnsi(withoutSidePane("中文│a\nabcd│b\n"))).toBe("中文\nabcd\n");
    const uneven = "中文│a\nab│b\n";
    expect(withoutSidePane(uneven)).toBe(uneven);
  });

  it("keeps the colors that the next row starts with", () => {
    expect(withoutSidePane("\x1b[2ma│\x1b[0mx\nb│y\n")).toBe("\x1b[2ma\x1b[0m\nb\n");
  });
});
