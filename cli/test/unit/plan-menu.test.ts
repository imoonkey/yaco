/** The menu of Codex 0.180.0 after a plan, on recorded screens. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripAnsi } from "../../src/lib/core/agent/model.ts";
import { readPermission } from "../../src/lib/core/agent/providers/permission.ts";

const screen = (name: string) => readFileSync(new URL(`../fixtures/screens/dialog/codex-plan-${name}.ansi`, import.meta.url), "utf-8");
const isMenu = (raw: string) => readPermission(raw, "codex")?.shown.kind === "planMenu";

it.each(["wide", "wrapped", "narrow", "low"])("%s: the key 1 implements the plan", (name) => {
  expect(readPermission(screen(name), "codex")).toMatchObject({ shown: { kind: "planMenu" }, allowKey: "1" });
  expect(readPermission(screen(name), "claude")).toBeNull();
});

describe("a menu in another form needs Terminal", () => {
  const raw = stripAnsi(screen("wide"));
  it.each<[string, string, string]>([
    ["another title", "Implement this plan?", "Use this plan?"],
    ["another first row", "Yes, implement this plan", "Yes, implement this plan (disabled)"],
    ["other words of the first row", "Switch to Default and start coding", "Switch to Full Access and start coding"],
    ["another use of the context", "3% used", "erase all files"],
    ["a use that is no number", "3% used", "1.2.3K used"],
    ["another last row", "No, stay in Plan mode", "No, delete the plan"],
    ["another footer", "esc back", "esc implement"],
  ])("%s", (_, from, to) => {
    expect(raw).toContain(from);
    expect(isMenu(raw)).toBe(true);
    expect(isMenu(raw.replace(from, to))).toBe(false);
  });

  it("when its rows are not lines of their own", () => {
    expect(isMenu(raw.replace(/\s+(?=[23]\. )/g, " "))).toBe(false);
    expect(isMenu(raw.replace("  3. No", "› 3. No"))).toBe(false);
  });

  it("when something is below it", () => {
    expect(isMenu(`${raw.trimEnd()}\n\n› Ask Codex`)).toBe(false);
  });
});
