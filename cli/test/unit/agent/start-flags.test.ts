import { describe, expect, it } from "vitest";
import { startFlagsOf } from "../../../src/lib/core/agent/providers/args.ts";
import { getProvider } from "../../../src/lib/core/agent/providers/index.ts";

const flags = (provider: string, ...args: string[]) => {
  const { restorableFlags, valueFlags } = getProvider(provider).command;
  return startFlagsOf(args, restorableFlags, valueFlags);
};
const again = (provider: string, start: string[], mode?: string) => getProvider(provider).command.flagsForRestore(start, mode);

describe("the start flags that a restore gives again", () => {
  it.each([
    ["claude", ["--name", "a", "do it"], []],
    ["claude", ["do it", "--model", "opus", "-n", "a", "--permission-mode=plan"], ["--model", "opus", "--permission-mode=plan"]],
    ["claude", ["--resume", "id", "--fork-session", "--effort", "low"], ["--effort", "low"]],
    ["claude", ["--model", "opus", "--", "--not a flag"], ["--model", "opus"]],
    ["codex", ["-m", "gpt", "resume", "id", "-c", "a=b", "-s", "read-only", "do it"], ["-m", "gpt", "-c", "a=b", "-s", "read-only"]],
    ["codex", ["--yolo", "do it"], ["--yolo"]],
  ])("%s %j", (provider, args, kept) => expect(flags(provider, ...args)).toEqual(kept));

  it.each([
    ["claude", ["--disallowedTools", "Bash", "do it"]],
    ["claude", ["--settings", "x.json"]],
    ["claude", ["--continue"]],
    ["claude", ["--model"]],
    ["claude", ["one", "two"]],
    ["claude", ["--", "one", "two"]],
    ["claude", ["--constructor"]],
    ["codex", ["--profile", "work"]],
  ])("%s %j is not known", (provider, args) => expect(flags(provider, ...args)).toBeUndefined());
});

describe("no more permission than at the end", () => {
  it.each([
    ["claude", [], undefined, null],
    ["claude", ["--dangerously-skip-permissions"], undefined, null],
    ["codex", [], undefined, null],
    ["claude", ["--model", "opus"], "bypassPermissions", ["--model", "opus"]],
    ["claude", ["--dangerously-skip-permissions", "--model", "opus"], "plan", ["--model", "opus", "--permission-mode", "plan"]],
    ["claude", ["--permission-mode", "plan"], "acceptEdits", ["--permission-mode", "acceptEdits"]],
    ["claude", ["--permission-mode", "plan"], undefined, ["--permission-mode", "plan"]],
    ["claude", ["--permission-mode", "bypassPermissions"], undefined, null],
    ["codex", ["-m", "gpt"], "bypassPermissions", ["-m", "gpt"]],
    ["codex", [], "default", null],
    ["codex", ["--yolo"], "default", null],
    ["codex", ["-s", "read-only", "-a", "never"], "default", ["-s", "read-only", "-a", "never"]],
  ])("%s %j in mode %s", (provider, start, mode, expected) => expect(again(provider, start, mode)).toEqual(expected));
});
