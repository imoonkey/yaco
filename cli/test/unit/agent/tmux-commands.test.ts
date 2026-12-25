/** The tmux command lines, run against a fake `tmux` on $PATH. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleAgent } from "../../../src/commands/agent/index.ts";
import { getProvider, listProviderIds } from "../../../src/lib/core/agent/providers/index.ts";
import { capturePane, createSession, snapshotTmuxProbe } from "../../../src/lib/core/agent/tmux.ts";

const ORIGINAL_PATH = process.env.PATH;
let root: string;

function fakeTmux(script: string): void {
  writeFileSync(join(root, "tmux"), `#!/bin/bash\n${script}\n`, { mode: 0o755 });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaco-tmux-commands-"));
  process.env.PATH = `${root}:${ORIGINAL_PATH}`;
});
afterEach(() => {
  process.env.PATH = ORIGINAL_PATH;
  rmSync(root, { recursive: true, force: true });
});

describe("createSession", () => {
  it("gives tmux the folder, also with characters of the shell and of tmux in its name", () => {
    const cwd = join(root, "a$HOME`id`\"b' #S##T#[x];");
    mkdirSync(cwd);
    fakeTmux(`if [ "$1" = new-session ]; then printf '%s\\n' "$@" > "${root}/args"; fi`);

    createSession("h", "cmd", cwd);

    const args = readFileSync(join(root, "args"), "utf-8").split("\n");
    expect(args[args.indexOf("-c") + 1]).toBe(join(root, "a$HOME`id`\"b' ##S####T#[x]\\;"));
  });

  it.each(listProviderIds())("gives %s a prompt with a last semicolon, which ends a command of tmux", (id) => {
    fakeTmux(`if [ "$1" = new-session ]; then printf '%s\\n' "$@" > "${root}/args"; fi`);
    const prompts = ["fix foo();", "find . -exec ls {} \\;", "a; b"];

    createSession("h", getProvider(id).command.build([...prompts, "--last"]), root);

    const args = readFileSync(join(root, "args"), "utf-8").trimEnd().split("\n");
    expect(args.slice(-4)).toEqual(["fix foo()\\;", "find . -exec ls {} \\\\;", "a; b", "--last"]);
  });

  it("leaves a session that ended at once to its exit report", () => {
    fakeTmux('case "$1" in set-option|has-session) echo "no such window: =h:" >&2; exit 1;; esac');
    expect(() => createSession("h", "cmd", root)).not.toThrow();
  });

  it("names the limit of tmux, and not the whole prompt, when the command is too long", () => {
    fakeTmux('if [ "$1" = new-session ]; then echo "command too long" >&2; exit 1; fi');
    expect(() => createSession("h", "secret-prompt", root)).toThrow(/^tmux takes a command of at most 16 KB/);
    expect(() => createSession("h", `'${"x".repeat(200_000)}'`, root)).toThrow(/^tmux takes a command of at most 16 KB/);
    fakeTmux('if [ "$1" = new-session ]; then echo "duplicate session: h" >&2; exit 1; fi');
    expect(() => createSession("h", "secret-prompt", root)).toThrow(/^tmux could not create the session: duplicate session: h$/);
  });
});

describe("mayAsk", () => {
  it.each([
    ["a screen that moved now", 0, "h", false],
    ["a still screen", 60, "h", true],
    ["a title that blinks", 0, "[ ! ] Action Required | a:b", true],
    ["the other half of the blink", 0, "[ . ] Action Required | a:b", true],
    ["a title with these words", 0, "Fix the Action Required mail", false],
    ["a title with a line separator", 60, "a\u2028b", true],
  ])("%s", (_, quietS, title, expected) => {
    fakeTmux(`echo "h:%1:42:${Math.floor(Date.now() / 1000) - quietS}:${title}"`);
    expect([snapshotTmuxProbe().mayAsk("h"), snapshotTmuxProbe().mayAsk("other")]).toEqual([expected, false]);
    expect(snapshotTmuxProbe().alive("h")).toBe(true);
  });
});

describe("capturePane", () => {
  it("reads a scrollback of some megabytes", () => {
    fakeTmux("head -c 3000000 /dev/zero | tr '\\0' x; echo; echo last");
    expect(capturePane("h", 1)).toBe("last");
    expect(capturePane("h")).toHaveLength(3_000_005);
  });

  it("asks tmux only for the lines that it needs", () => {
    fakeTmux(`echo "$@"`);
    expect(capturePane("h", 15)).toMatch(/ -S -15$/);
    expect(capturePane("h")).toMatch(/ -S -$/);
  });

  it.each(["x", "0", "-3", "1.5"])("refuses --lines %s", async (lines) => {
    await expect(handleAgent(["capture", "h", "--lines", lines], { json: true })).rejects.toThrow(/--lines requires a positive integer/);
  });
});
