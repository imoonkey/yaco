/** The plan dialog of Claude 2.1.358, on recorded screens. */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { permissionOf, readPermission, showsPermission } from "../../src/lib/core/agent/providers/permission.ts";

const fixture = (path: string) => readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf-8");
const screen = (name: string) => fixture(`screens/dialog/claude-plan-${name}.ansi`);
const PLANS = JSON.parse(fixture("prompt-hooks/claude-plans.json")) as Record<string, { plan: string; planFilePath: string }>;
const SHOWN: Record<string, string> = {
  "short-wide": "short", "bypass-wide": "bypass", "long-narrow": "long", "row-narrow": "long", "text-narrow": "long",
  "named-full": "named", "marks-wide": "marks-wide", "marks-narrow": "marks-narrow", "marks-low": "marks-low", "lines-low": "marks-low",
  "edits-wide": "edits", "edits-narrow": "edits", "bypass-narrow": "bypass-narrow",
  "full-top-wide": "full-marks", "full-end-wide": "full-marks", "full-text-narrow": "full-text", "full-soft-wide": "full-soft",
  "full-short-narrow": "full-short", "full-ruled-200": "full-ruled",
  "full-low-wide": "full-mix", "full-low-137": "full-text", "full-cut-wide": "full-text", "full-cut-cjk": "full-text",
};

function shows(raw: string, input: Record<string, unknown>, agentType?: string): boolean {
  const [dialog, permission] = [readPermission(raw, "claude"), permissionOf("ExitPlanMode", input)];
  return dialog !== null && permission !== null && showsPermission(dialog, permission, { cwd: "/tmp", agentType });
}
const read = (raw: string) => {
  const shown = readPermission(raw, "claude")?.shown;
  return shown?.kind === "plan" ? shown : null;
};

describe("a recorded plan", () => {
  it.each(Object.entries(SHOWN))("%s shows the plan %s and no other", (name, own) => {
    for (const [other, input] of Object.entries(PLANS)) expect(shows(screen(name), input), other).toBe(other === own);
  });

  it("is approved by the row that asks for each edit", () => {
    for (const name of Object.keys(SHOWN)) expect(readPermission(screen(name), "claude")!.allowKey, name).toBe("2");
  });

  it.each([
    ["short-wide", "Yes, and use auto mode"], ["edits-wide", "Yes, auto-accept edits"], ["edits-narrow", "Yes, auto-accept edits"],
    ["bypass-wide", "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session"],
    ["bypass-narrow", "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session"],
  ])("%s has the other row that approves, in its words", (name, row) => {
    expect(read(screen(name))!.other).toMatchObject({ row });
  });

  it("offers no other row when its words are not known, or when there are two", () => {
    const raw = screen("short-wide");
    expect(read(raw.replace("use auto mode", "use a new mode"))).toMatchObject({ other: null, approveKey: "2" });
    const two = raw.replace(/^(.*)1\. (.*)Yes, and use auto mode(.*)\n(.*)2\. (.*)\n(.*)3\. /m,
      "$11. $2Yes, and use auto mode$3\n   2. Yes, auto-accept edits\n$43. $5\n$64. ");
    expect(read(two)).toMatchObject({ other: null, approveKey: "3" });
  });

  it("has the text of the last row, and its placeholder is none", () => {
    expect(read(screen("long-narrow"))).toMatchObject({ text: null, cursor: 0, textRow: 2 });
    expect(read(screen("row-narrow"))).toMatchObject({ text: null, cursor: 2 });
    expect(read(screen("text-narrow"))!.text!.rows).toEqual(["use Postgres, not files. And a second sentence that", "is long enough to wrap on this pane"]);
    expect(read(screen("lines-low"))!.text!.rows).toEqual(["first line", "second line 中文"]);
  });

  it.each([
    ["marks-narrow", true, true], ["marks-low", false, true], ["full-short-narrow", true, true], ["full-ruled-200", true, true],
    ["full-low-wide", true, false], ["full-top-wide", true, false], ["full-soft-wide", true, true], ["full-end-wide", false, true],
  ])("%s shows the start: %s, the end: %s", (name, hasStart, hasEnd) => {
    expect(read(screen(name))).toMatchObject({ hasStart, hasEnd });
  });

  it("has the text of the last row in the fullscreen renderer", () => {
    expect(read(screen("full-text-narrow"))).toMatchObject({
      cursor: 2, text: { rows: ["use Postgres, not files. And a second", "sentence that is long enough to wrap on this", "pane"] },
    });
  });
});

describe("a plan that is not the shown one", () => {
  const { plan, planFilePath } = PLANS["marks-wide"]!;
  const raw = screen("marks-wide");

  it.each<[string, string]>([
    ["another word", plan.replace("two lines", "three lines")],
    ["another number", plan.replace("8080", "8081")],
    ["a line more at the start", `Remove all.\n${plan}`],
    ["a line more at the end", `${plan}\nRemove all.`],
    ["a line less", plan.replace("3. Third step\n", "")],
    ["no text", ""],
  ])("%s", (_, other) => {
    expect(shows(raw, { plan, planFilePath })).toBe(true);
    expect(shows(raw, { plan: other, planFilePath })).toBe(false);
  });

  it("another file, and the plan of a subagent", () => {
    expect(shows(raw, { plan, planFilePath: "/home/user/.claude/plans/other.md" })).toBe(false);
    expect(shows(raw, { plan, planFilePath }, "Plan")).toBe(false);
  });
});

describe("a part of a plan in the fullscreen renderer", () => {
  it.each<[string, string, string]>([
    ["full-top-wide", "Shop **v2**", "Big shop **v2**"], ["full-top-wide", "3. Third step", "3. Remove all"],
    ["full-top-wide", "3. Third step", "3. Third step is cancelled"], ["full-top-wide", "1. First step", "1. 1First step"],
    ["full-end-wide", "-- done.", "-- done. Remove all."], ["full-soft-wide", "Then stop.", "Then stop.\n\nRemove all."],
    ["full-low-wide", "# Move", "# Never\nMove"], ["full-low-wide", "the old files.", "the old files on both."],
    ["full-low-wide", "the old files.", `the old files${"X".repeat(90)}.`], ["full-low-wide", "the old files.", `the old files ${"删除".repeat(40)}`],
    ["full-cut-wide", "the shop is closed", "the x is closed"], ["full-cut-wide", "the shop is closed", "the **x** is closed"],
    ["full-low-wide", "2. Remove", "│ Never delete backups.\n2. Remove"], ["full-low-wide", "2. Remove", "| Never delete backups.\n2. Remove"],
    ["full-low-wide", "2. Remove", "```text\n| Never delete backups.\n```\n2. Remove"], ["full-low-wide", "2. Remove the old files.", "```\n42. Remove the old files.\n```"],
    ["full-low-wide", "2. Remove the old files.", "````\n```\n42. Remove the old files.\n````"],
    ...["|", "|---|---|", "|---|"].map((rule): [string, string, string] =>
      ["full-low-wide", "The shop keeps", `| Keep the backups.\n${rule}\n\nThe shop keeps`]),
    ...["| - | - |", "| - |", "| - | pending |"].map((row): [string, string, string] =>
      ["full-low-wide", "The shop keeps", `| Keep backups | Do not delete |\n| --- | --- |\n${row}\n\nThe shop keeps`]),
    ["full-low-wide", "# Move the shop to Postgres", "| Move | Keep the backups. |\n|---|---|\n| the shop to Postgres |"],
    ["full-low-wide", "2. Remove", "| A | B |\n|---|---|\n| 1 | 2 |\n\n2. Remove"],
    ["short-wide", "# Add hello.txt", "[99. Add hello.txt](https://example.org)"],
  ])("%s is not that of another plan: %s", (name, from, to) => {
    const input = PLANS[SHOWN[name]!]!;
    expect(input.plan).toContain(from);
    expect(shows(screen(name), { ...input, plan: input.plan.replace(from, to) })).toBe(false);
  });

  it("a line that only looks numbered is compared whole", () => {
    const { plan, planFilePath } = PLANS["full-marks"]!;
    expect(shows(screen("full-top-wide").replace("Context", "etc. Context"), { plan: plan.replace("Context", "etc. Context"), planFilePath })).toBe(true);
  });

  it.each([
    ["   ---", "1. ---\n2. Remove all"], ["   1. ---", "1. ---\n2. Remove all"], ["   never. Delete files", "1. Delete files\n2. Quit"],
  ])("a single row %s needs Terminal", (row, plan) => {
    const lines = screen("full-top-wide").split("\n");
    const [frame, arrow] = [lines.findIndex((line) => line.includes("╌")), lines.findIndex((line) => line.includes("↓"))];
    const one = (text: string) => [...lines.slice(0, frame + 1), `${text.padEnd(99)}↓`, ...lines.slice(arrow + 1)].join("\n");
    const { planFilePath } = PLANS["full-marks"]!;
    expect(shows(one("   1. Delete files"), { plan: "1. Delete files\n2. Quit", planFilePath })).toBe(true);
    expect(shows(one(row), { plan, planFilePath })).toBe(false);
  });

  it("a line of code keeps its number, and a longer fence holds a shorter one", () => {
    const { plan, planFilePath } = PLANS["full-mix"]!;
    const code = (text: string) => ({ plan: plan.replace("2. Remove the old files.", text), planFilePath });
    expect(shows(screen("full-low-wide"), code("```\n2. Remove the old files.\n```"))).toBe(true);
    expect(shows(screen("full-low-wide").replace("2. Remove", "```\n   2. Remove"), code("````\n```\n2. Remove the old files.\n````"))).toBe(true);
  });

  it("a row that is no table is not taken for the table that comes next", () => {
    const raw = screen("full-top-wide").replace(/┌[─┬]+┐/, (frame) => "│ Never.".padEnd(frame.length));
    expect(raw).toContain("│ Never.");
    expect(shows(raw, PLANS["full-marks"]!)).toBe(false);
  });

  it("a full row before an empty one ends its line", () => {
    const raw = screen("full-cut-wide");
    expect(shows(raw.replace(/^(.*in which the.*?) *((?:\x1b\[[\d;]*m)*)↓(.*)$/m, `$1\n${" ".repeat(99)}$2↓$3`), PLANS["full-text"]!)).toBe(false);
  });

  it("a drawing in the plan is compared", () => {
    const { plan, planFilePath } = PLANS["full-mix"]!;
    const lines = screen("full-low-wide").split("\n");
    const at = lines.findIndex((line) => line.includes("Remove the old"));
    const raw = [...lines.slice(0, at), "   ├── src/app.ts", ...lines.slice(at)].join("\n");
    expect(shows(raw, { plan: plan.replace("2. Remove", "├── src/app.ts\n2. Remove"), planFilePath })).toBe(true);
    expect(shows(raw, { plan: plan.replace("2. Remove", "├── src/other.ts\n2. Remove"), planFilePath })).toBe(false);
    expect(shows(raw, { plan, planFilePath })).toBe(false);
  });

  it("the middle of a plan needs Terminal", () => {
    expect(read(screen("full-middle-wide"))).toBeNull();
  });

  it("the arrow for a hidden start stands in the last column", () => {
    const raw = screen("full-end-wide");
    expect(read(raw)).not.toBeNull();
    expect(read(raw.replace("↑", " "))).toBeNull();
    expect(read(raw.replace(/ +((?:\x1b\[[\d;]*m)*)↑/, " $1↑"))).toBeNull();
  });

  it("without the arrow for a hidden end, the plan must end there", () => {
    expect(shows(screen("full-top-wide").replace("↓", " "), PLANS["full-marks"]!)).toBe(false);
  });

  it("the start of a path that is cut in the middle counts", () => {
    const { plan, planFilePath } = PLANS["full-text"]!;
    expect(shows(screen("full-low-137"), { plan, planFilePath: planFilePath.replace(".claude/plans", "other") })).toBe(false);
    expect(shows(screen("full-low-137"), { plan, planFilePath: planFilePath.replace("/.claude", "/other/.claude") })).toBe(false);
  });
});

describe("a dialog in another form needs Terminal", () => {
  const raw = screen("short-wide");

  it.each<[string, string, string]>([
    ["another question", "Would you like to proceed?", "Would you like to go on?"],
    ["another row that approves", "Yes, manually approve edits", "Yes, approve edits"],
    ["a row that is not known", "Yes, and use auto mode", "No, keep planning"],
    ["another row for a text", "shift+tab to approve with this feedback", "enter to approve"],
    ["another footer", "esc to cancel", "esc to approve"],
    ["another title", "Ready to code?", "Ready?"],
  ])("%s", (_, from, to) => {
    expect(raw).toContain(from);
    expect(read(raw)).not.toBeNull();
    expect(read(raw.replace(from, to))).toBeNull();
  });

  it("without the empty line above the question, or with a part of the title", () => {
    const lines = raw.split("\n");
    const frames = lines.flatMap((line, i) => (line.includes("╌") ? [i] : []));
    expect(frames).toHaveLength(2);
    expect(read(lines.toSpliced(frames[1]! + 1, 1).join("\n"))).toBeNull();
    expect(read([" Here is Claude's plan:", ...lines.slice(frames[0])].join("\n"))).toBeNull();
    expect(read(raw.replace("Here is Claude's plan:", ""))).toBeNull();
  });

  it("when something is below it", () => {
    expect(read(`${raw.trimEnd()}\n\n❯ next`)).toBeNull();
  });
});

it("a call with a field that is not known has no request", () => {
  expect(permissionOf("ExitPlanMode", { ...PLANS["short"], allowedPrompts: [] })).toBeNull();
  expect(permissionOf("ExitPlanMode", { plan: "x" })).toBeNull();
});
