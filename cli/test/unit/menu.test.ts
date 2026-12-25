import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readMenu } from "../../src/lib/core/agent/providers/menu.ts";

const folder = (name: string) => new URL(`../fixtures/screens/${name}/`, import.meta.url);
const read = (path: string) => readFileSync(new URL(`${path}.ansi`, folder(".")), "utf-8");

it.each([
  ["claude-menu-usage", true], ["claude-menu-model", false], ["claude-menu-artifacts", true], ["claude-menu-switch", false],
  ["claude-menu-config", false], ["claude-menu-login", false], ["claude-btw-wide", false], ["claude-btw-answer-narrow", false],
  ["claude-btw-answering-wide", false], ["claude-btw-answering-narrow", false],
  ["codex-menu-status", true], ["codex-diff-wide", true],
  ["codex-menu-model", false], ["codex-menu-perm", false], ["codex-menu-resume", false], ["codex-menu-review", false],
  ["codex-side-wide", false], ["codex-agents-wide", false],
])("%s: Escape closes it: %s", (name, closes) => {
  expect(readMenu(read(`dialog/${name}`), name.split("-")[0]!)).toEqual({ closes });
});

it.each(readdirSync(folder("dialog")).filter((file) => /-(perm|plan|single|multi|limit)-/.test(file)))("%s waits for an answer: no Escape", (file) => {
  const screen = read(`dialog/${file.replace(".ansi", "")}`);
  expect(readMenu(screen, file.split("-")[0]!)).toEqual({ closes: false });
  // In a low pane only its last rows show.
  expect(readMenu(screen.trimEnd().split("\n").slice(-5).join("\n"), file.split("-")[0]!)?.closes).not.toBe(true);
});

it.each(readdirSync(folder("box")))("%s is no menu", (file) => {
  expect(readMenu(read(`box/${file.replace(".ansi", "")}`), file.split("-")[0]!)).toBeNull();
});

it.each([
  ["codex", 'Allow the demo MCP server to run tool "delete_file"?\n  1. Allow\n  enter to submit | esc to cancel'],
  ["claude", 'MCP server "demo" requests your input\n\n  enter to submit · esc to cancel'],
  ["claude", "▔▔▔▔▔▔\n  Login\n\n  Opening browser to sign in…\n\n  esc to cancel"],
])("%s: a request without a hook is not closed", (provider, screen) => expect(readMenu(screen, provider)).toEqual({ closes: false }));

it("an empty screen is no menu", () => expect(readMenu("\n\n", "claude")).toBeNull());
