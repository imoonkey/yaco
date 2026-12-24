import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { runGit } from "../../../../src/lib/core/worktree/git.ts";

const savedPath = process.env["PATH"];
const bin = mkdtempSync(join(tmpdir(), "yaco-run-git-"));

afterEach(() => {
  process.env["PATH"] = savedPath;
  rmSync(bin, { recursive: true, force: true });
});

it("runGit fails on output that does not fit, and does not return a part of it", () => {
  writeFileSync(join(bin, "git"), "#!/bin/sh\nhead -c 70000000 /dev/zero\n", { mode: 0o755 });
  process.env["PATH"] = `${bin}:${savedPath}`;
  const r = runGit(["ls-files"]);
  expect(r.status).not.toBe(0);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain("ENOBUFS");
});
