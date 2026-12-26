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

function shows(name: string, tool: string, input: Record<string, unknown>, change = (raw: string) => raw): boolean {
  const dialog = readPermission(change(recorded(name)), "claude");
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
    const dialog = readDialog(recorded("claude-question"), "claude");
    expect(dialog).toMatchObject({ kind: "question", question: { rows: ["Which CSV separator should be used?"] } });
  });
});

describe("a dialog that must stay for Terminal", () => {
  const call = (command: string) => ({ command, description: "Run node test runner and show last three lines" });
  const row = "node --test 2>&1 | tail -3";
  const asCommand = (command: string) => (raw: string) => {
    expect(raw.split(row).length).toBeGreaterThan(1);
    return raw.replaceAll(row, command);
  };

  it("has an edge in its command, wherever that is", () => {
    for (const shown of ["echo 🇺🇸🇺🇸🇺🇸 done", "echo 👍🏽 done", "echo done"]) {
      for (const gap of ["", "     ", " ".repeat(40)]) {
        const change = asCommand(`${shown}${gap}│;touch /tmp/x`);
        expect(shows("claude-perm-bash", "Bash", call(shown), change), `${shown}${gap}`).toBe(false);
      }
    }
  });

  it("is beside a pane that has the keys", () => {
    const change = (raw: string) => raw.replace(/│[^│\n]*\n?$/, "│  esc to go back · ctrl+x to close\n");
    expect(shows("claude-perm-bash", "Bash", call(row))).toBe(true);
    expect(shows("claude-perm-bash", "Bash", call(row), change)).toBe(false);
  });
});

describe("a plan", () => {
  const plain = stripAnsi(readFileSync(new URL("../fixtures/screens/dialog/claude-plan-short-wide.ansi", import.meta.url), "utf-8")).trimEnd().split("\n");
  const width = Math.max(...plain.map((row) => row.length));
  const read = (rows: string[]) => readPermission(rows.map((row) => `${row.padEnd(width)}│ file`).join("\n"), "claude");

  it("is read beside a pane only when no row hides its start", () => {
    expect(read(plain)?.shown.kind).toBe("plan");
    const row = plain.findIndex((line) => line.includes("Write the text hi"));
    expect(read(plain.with(row, " a │ b"))).toBeNull();
  });
});

describe("other rows", () => {
  it("with characters of any width above the dialog change nothing", () => {
    const call = { command: "node --test 2>&1 | tail -3", description: "Run node test runner and show last three lines" };
    const change = (raw: string) => raw.replace("I re-read it", "⚠️ 🇺🇸 it");
    expect(change(recorded("claude-perm-bash"))).not.toBe(recorded("claude-perm-bash"));
    expect(shows("claude-perm-bash", "Bash", call, change)).toBe(true);
  });

  it("stay whole without a dialog", () => {
    const idle = recorded("claude-idle").replace(/\n$/, "").split("\n");
    expect(withoutSidePane(idle)).toEqual(idle);
    expect(inputBoxOpen(recorded("claude-idle"), "claude")).toBe(true);
  });

  it("keep the bar of a long command and the colors that the next row starts with", () => {
    expect(withoutSidePane([" │ a│x", "  │ q│x", "\x1b[2mb│\x1b[0mx", "c│y"])).toEqual([" │ a", "  │ q", "\x1b[2mb\x1b[0m", "c"]);
  });
});
