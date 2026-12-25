/** What `merge` refuses, on real git repositories. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeWorktree } from "../../../../src/lib/core/worktree/merge.ts";

let root: string;
let repo: string;
let worktree: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", `${file} ${text}`);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yaco-merge-")));
  repo = join(root, "repo");
  worktree = join(repo, ".yaco", "worktrees", "one");
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\n");
  commit(repo, "a", "base");
  git(repo, "worktree", "add", "-q", "-b", "task/one", worktree);
  commit(worktree, "b", "work");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const merge = (base = "main") => mergeWorktree("one", { mode: "local", base, cwd: repo });

describe("merge --mode local", () => {
  it("merges the branch of the worktree", () => {
    expect(merge()).toMatchObject({ merged: true });
    expect(git(repo, "rev-parse", "main")).toBe(git(repo, "rev-parse", "task/one"));
  });

  it.each([
    ["a detached HEAD", ["checkout", "-q", "--detach"]],
    ["another branch", ["checkout", "-q", "-b", "feature"]],
  ])("refuses %s, whose commits it would not merge", (_, args) => {
    git(worktree, ...args);
    commit(worktree, "c", "more");
    const before = git(repo, "rev-parse", "main", "task/one", "HEAD");
    expect(() => merge()).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining("not on task/one") }));
    expect(git(repo, "rev-parse", "main", "task/one", "HEAD")).toBe(before);
  });

  it("keeps a rebase that is not complete", () => {
    commit(worktree, "a", "mine");
    commit(worktree, "d", "last");
    commit(repo, "a", "theirs");
    expect(() => git(worktree, "rebase", "main")).toThrow();
    commit(worktree, "a", "resolved");
    const resolved = git(worktree, "rev-parse", "HEAD");
    expect(() => merge()).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(git(worktree, "rev-parse", "HEAD")).toBe(resolved);
  });

  it.each(["origin/main", "v1", "HEAD"])("refuses the base %s, which is no local branch", (base) => {
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "tag", "v1");
    expect(() => merge(base)).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });
});
