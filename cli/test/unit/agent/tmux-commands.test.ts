/** The tmux command lines, run against a fake `tmux` on $PATH. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../../../src/lib/core/agent/tmux.ts";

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
  it("gives tmux the folder as it is, also with characters of the shell and of tmux", () => {
    const cwd = join(root, "a$HOME`id`\"b' #S");
    mkdirSync(cwd);
    fakeTmux(`if [ "$1" = new-session ]; then printf '%s\\n' "$@" > "${root}/args"; fi`);

    createSession("h", "cmd", cwd);

    const args = readFileSync(join(root, "args"), "utf-8").split("\n");
    expect(args[args.indexOf("-c") + 1]).toBe(cwd.replace("#", "##"));
  });

  it("names the limit of tmux, and not the whole prompt, when the command is too long", () => {
    fakeTmux('if [ "$1" = new-session ]; then echo "command too long" >&2; exit 1; fi');
    expect(() => createSession("h", "secret-prompt", root)).toThrow(/^tmux takes a command of at most 16 KB/);
  });
});
