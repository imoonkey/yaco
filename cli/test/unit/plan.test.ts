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
  "full-top-wide": "full-marks", "full-middle-wide": "full-marks", "full-end-wide": "full-marks", "full-text-narrow": "full-marks",
  "full-short-narrow": "full-short", "full-ruled-200": "full-ruled",
  "full-low-wide": "full-mix", "full-low-137": "full-mix",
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
    ["full-low-wide", true, false], ["full-top-wide", true, false], ["full-middle-wide", false, false], ["full-end-wide", false, true],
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
  const input = PLANS["full-marks"]!;

  it.each<[string, string, string]>([
    ["full-top-wide", "Shop **v2**", "Big shop **v2**"], ["full-top-wide", "3. Third step", "3. Remove all"],
    ["full-middle-wide", "deep one", "deep two"], ["full-middle-wide", "2. Second step", "2. Second step\n   - Remove all"],
    ["full-end-wide", "-- done.", "-- done. Remove all."],
    ["full-top-wide", "3. Third step", "3. Third step is cancelled"], ["full-middle-wide", "1. First step", "1. Never First step"],
  ])("%s is not that of another plan: %s", (name, from, to) => {
    expect(input.plan).toContain(from);
    expect(shows(screen(name), { ...input, plan: input.plan.replace(from, to) })).toBe(false);
  });

  it("can start and end inside a line only where a row is full", () => {
    const raw = screen("full-middle-wide").split("\n");
    const top = raw.findIndex((line) => line.includes("▔")) + 1;
    const rule = raw.findLastIndex((line) => /^\S*\s*\S*─{20}/.test(line));
    const window = (from: number, to: number) => {
      const rows = raw.slice(top + from, top + to).map((line) => line.replace(/\x1b\[[\d;]*m/g, "").replace(/[↑↓]$/, "").trimEnd());
      rows[0] = `${rows[0]!.padEnd(99)}↑`;
      rows[rows.length - 1] = `${rows.at(-1)!.padEnd(99)}↓`;
      return [...raw.slice(0, top), ...rows, ...raw.slice(rule)].join("\n");
    };
    const other = (from: string, to: string) => ({ ...input, plan: input.plan.replace(from, to) });
    expect(shows(window(2, 9), input), "starts with the second row of a line").toBe(true);
    expect(shows(window(0, 2), input), "ends with its first row").toBe(true);
    expect(shows(window(3, 9), input), "starts with a line").toBe(true);
    expect(shows(window(3, 9), other("nested one", "never nested one"))).toBe(false);
    expect(shows(window(1, 8), input), "ends with a line").toBe(true);
    expect(shows(window(1, 8), other("Second step", "Second step is cancelled"))).toBe(false);
  });

  it("an arrow in the text is no sign of a hidden part", () => {
    for (const arrow of ["↑", "↓"]) {
      const raw = screen("full-middle-wide");
      expect(read(raw)).not.toBeNull();
      expect(read(raw.replace(new RegExp(`.*${arrow}.*`), `   ${arrow}`)), arrow).toBeNull();
    }
  });

  it("is found fast in a long plan", () => {
    const plan = Array.from({ length: 1100 }, (_, i) => `Step ${i % 7} of the plan has a text that repeats often in it`).join("\n");
    const start = performance.now();
    expect(shows(screen("full-middle-wide"), { ...input, plan })).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("without the arrow, a missing start or end needs Terminal", () => {
    expect(read(screen("full-top-wide").replace("↓", " "))).toBeNull();
    expect(read(screen("full-end-wide").replace("↑", " "))).toBeNull();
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
  });

  it("when something is below it", () => {
    expect(read(`${raw.trimEnd()}\n\n❯ next`)).toBeNull();
  });
});

it("a call with a field that is not known has no request", () => {
  expect(permissionOf("ExitPlanMode", { ...PLANS["short"], allowedPrompts: [] })).toBeNull();
  expect(permissionOf("ExitPlanMode", { plan: "x" })).toBeNull();
});
