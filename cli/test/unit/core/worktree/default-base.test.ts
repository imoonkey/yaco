import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { cleanupMerged } from "../../../../src/lib/core/worktree/cleanup-merged.ts";
import { createWorktree } from "../../../../src/lib/core/worktree/create.ts";
import { mergeWorktree } from "../../../../src/lib/core/worktree/merge.ts";

let repo: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const commit = () => git("commit", "-q", "--allow-empty", "-m", "first");

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "yaco-default-base-")));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it("is master in a repo that has only master, for create, merge and cleanup", () => {
  git("init", "-q", "-b", "master");
  commit();
  expect(createWorktree("one", { cwd: repo })).toMatchObject({ base: "master", reused: false });
  expect(mergeWorktree("one", { cwd: repo, mode: "local" })).toMatchObject({ base: "master" });
  expect(cleanupMerged({ cwd: repo }).base).toBe("master");
});

it("is main when both exist", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("branch", "master");
  expect(createWorktree("one", { cwd: repo }).base).toBe("main");
});

it("is main when only the remote has it: the clone is from before a rename of master", () => {
  git("init", "-q", "-b", "master");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  expect(cleanupMerged.bind(null, { cwd: repo })).toThrow(/not a local branch: main/);
});

it("that only the remote has is named as such", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("update-ref", "refs/remotes/origin/release", "HEAD");
  expect(() => createWorktree("one", { cwd: repo, base: "release" })).toThrow(/--base origin\/release/);
});

it("without a commit says what to do", () => {
  git("init", "-q", "-b", "main");
  expect(() => createWorktree("one", { cwd: repo })).toThrow(/"main" has no commit.*first commit.*--base/);
});
