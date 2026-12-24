import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { runGit } from "../../src/lib/core/worktree/git.ts";

const root = mkdtempSync(join(tmpdir(), "yaco-git-layout-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("runs no program that a folder in the layout of a git directory names", () => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  const folder = join(root, "docs");
  for (const dir of ["objects", "refs/heads"]) mkdirSync(join(folder, dir), { recursive: true });
  writeFileSync(join(folder, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(folder, "program.sh"), `#!/bin/sh\ntouch '${join(root, "ran")}'\n`, { mode: 0o755 });
  writeFileSync(join(folder, "config"), `[core]
repositoryformatversion = 0
bare = false
worktree = .
fsmonitor = ${join(folder, "program.sh")}
`);

  runGit(["ls-files", "--error-unmatch", "--", "x"], folder);
  runGit(["status", "--porcelain"], folder);
  expect(existsSync(join(root, "ran"))).toBe(false);
});
