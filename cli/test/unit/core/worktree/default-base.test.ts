import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { cleanupMerged } from "../../../../src/lib/core/worktree/cleanup-merged.ts";
import { cleanupWorktree } from "../../../../src/lib/core/worktree/cleanup.ts";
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
  expect(cleanupMerged.bind(null, { cwd: repo })).toThrow(/"main" is not a local branch: only origin has it: `git branch main origin\/main`/);
});

it("starts a worktree at the branch, not at a tag with its name", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("tag", "main");
  git("commit", "-q", "--allow-empty", "-m", "second");
  const { path } = createWorktree("one", { cwd: repo });
  expect(git("-C", path, "rev-parse", "HEAD")).toEqual(git("rev-parse", "refs/heads/main"));
});

it("starts a worktree at origin/main when only the remote has main, and does not push there", () => {
  git("init", "-q", "-b", "master");
  commit();
  git("commit", "-q", "--allow-empty", "-m", "second");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("remote", "add", "origin", "/nowhere");
  git("reset", "-q", "--hard", "HEAD~1");
  const { path } = createWorktree("one", { cwd: repo });
  expect(git("-C", path, "rev-parse", "HEAD")).toEqual(git("rev-parse", "origin/main"));
  expect(String(git("for-each-ref", "--format=%(upstream)", "refs/heads/task/one")).trim()).toBe("");
});

it("starts at the checkout for HEAD, also in a clone, and never has an upstream", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("remote", "add", "origin", "/nowhere");
  git("checkout", "-q", "-b", "dev");
  git("commit", "-q", "--allow-empty", "-m", "second");
  const { path } = createWorktree("one", { cwd: repo, base: "HEAD" });
  expect(git("-C", path, "rev-parse", "HEAD")).toEqual(git("rev-parse", "dev"));
  createWorktree("two", { cwd: repo, base: "origin/main" });
  expect(String(git("for-each-ref", "--format=%(upstream)", "refs/heads/task")).trim()).toBe("");
});

it("says when the branch was there before", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("branch", "task/old");
  expect(createWorktree("old", { cwd: repo })).toMatchObject({ reused: false, hadBranch: true });
  expect(createWorktree("new", { cwd: repo })).toMatchObject({ reused: false, hadBranch: false });
});

it("that only the remote has needs no origin/", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("update-ref", "refs/remotes/origin/release", "HEAD");
  expect(createWorktree("one", { cwd: repo, base: "release" })).toMatchObject({ base: "release", reused: false, remoteBase: true });
  for (const step of [() => mergeWorktree("one", { cwd: repo, mode: "local", base: "release" }), () => cleanupWorktree("one", { cwd: repo, base: "release" })]) {
    expect(step).toThrow(/"release" is not a local branch: only origin has it: `git branch release origin\/release`/);
  }
  expect(() => cleanupWorktree("one", { cwd: repo, base: "origin/release" })).toThrow(/"origin\/release" is not a local branch: only origin has it: `git branch release origin\/release`/);
  git("branch", "release", "origin/release");
  expect(() => cleanupWorktree("one", { cwd: repo, base: "origin/release" })).toThrow(/"origin\/release" is not a local branch: name it with `--base release`/);
  expect(mergeWorktree("one", { cwd: repo, mode: "local", base: "release" })).toMatchObject({ merged: true });
  expect(cleanupWorktree("one", { cwd: repo, base: "release" }).removed).toEqual({ worktree: true, branch: true });
});

it("does not offer to make a branch HEAD", () => {
  git("init", "-q", "-b", "main");
  commit();
  git("update-ref", "refs/remotes/origin/HEAD", "HEAD");
  createWorktree("one", { cwd: repo });
  for (const base of ["HEAD", "origin/HEAD"]) {
    expect(() => cleanupWorktree("one", { cwd: repo, base })).toThrow(/is not a local branch: name one with --base/);
  }
});

it("without a commit says what to do", () => {
  git("init", "-q", "-b", "main");
  expect(() => createWorktree("one", { cwd: repo })).toThrow(/"main" has no commit.*first commit.*--base/);
});

it("needs a repository", () => {
  expect(() => createWorktree("one", { cwd: repo })).toThrow(expect.objectContaining({
    code: "ENV", message: expect.stringContaining(`not in a git repository (cwd=${repo}): fatal`),
  }));
});
