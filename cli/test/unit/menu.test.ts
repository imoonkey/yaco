import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readMenu } from "../../src/lib/core/agent/providers/menu.ts";

const folder = (name: string) => new URL(`../fixtures/screens/${name}/`, import.meta.url);
const read = (path: string) => readFileSync(new URL(`${path}.ansi`, folder(".")), "utf-8");

it.each([
  ["claude-menu-usage", true], ["claude-menu-model", true], ["claude-menu-artifacts", true], ["claude-menu-switch", true],
  ["claude-menu-config", false], ["claude-menu-login", false], ["claude-btw-wide", false], ["claude-btw-answer-narrow", false],
  ["codex-menu-status", true], ["codex-diff-wide", true],
  ["codex-menu-model", false], ["codex-menu-perm", false], ["codex-menu-resume", false], ["codex-menu-review", false],
  ["codex-side-wide", false], ["codex-agents-wide", false],
])("%s: Escape closes it: %s", (name, closes) => {
  expect(readMenu(read(`dialog/${name}`), name.split("-")[0]!)).toEqual({ closes });
});

it.each(readdirSync(folder("dialog")).filter((file) => /-(perm|plan|single|multi|limit)-/.test(file)))("%s waits for an answer: no Escape", (file) => {
  expect(readMenu(read(`dialog/${file.replace(".ansi", "")}`), file.split("-")[0]!)).toEqual({ closes: false });
});

it.each(readdirSync(folder("box")))("%s is no menu", (file) => {
  expect(readMenu(read(`box/${file.replace(".ansi", "")}`), file.split("-")[0]!)).toBeNull();
});

it("an empty screen is no menu", () => expect(readMenu("\n\n", "claude")).toBeNull());
