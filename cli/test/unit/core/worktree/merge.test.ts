/** What `merge` refuses, on real git repositories. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeWorktree } from "../../../../src/lib/core/worktree/merge.ts";

let root: string;
let repo: string;
let worktree: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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
  git(repo, "config", "user.name", "t"); // For the rebase of the merge too.
  git(repo, "config", "user.email", "t@example.com");
  writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\n");
  commit(repo, "a", "base");
  git(repo, "worktree", "add", "-q", "-b", "task/one", worktree);
  commit(worktree, "b", "work");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const merge = (base = "main") => mergeWorktree("one", { mode: "local", base, cwd: repo });

describe("merge --mode local", () => {
  it("merges into a base that has the name of a file", () => {
    commit(repo, "main", "x");
    git(worktree, "rebase", "-q", "refs/heads/main", "--");
    expect(merge()).toMatchObject({ merged: true });
  });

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

  it("does not write over an ignored file of the primary checkout", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(repo, "notes"), "mine");
    writeFileSync(join(worktree, "notes"), "theirs");
    git(worktree, "add", "-f", "notes");
    git(worktree, "commit", "-qm", "notes");
    expect(() => merge()).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining("notes") }));
    expect(readFileSync(join(repo, "notes"), "utf-8")).toBe("mine");
  });

  it("does not write over an ignored file when it switches the primary checkout to the base", () => {
    git(repo, "checkout", "-q", "-b", "side");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(repo, "notes"), "theirs");
    git(repo, "checkout", "-q", "main");
    git(repo, "add", "-f", "notes");
    git(repo, "commit", "-qm", "notes");
    git(repo, "checkout", "-q", "side");
    writeFileSync(join(repo, "notes"), "mine");
    expect(() => merge()).toThrow(expect.objectContaining({ message: expect.stringContaining("notes") }));
    expect(readFileSync(join(repo, "notes"), "utf-8")).toBe("mine");
  });

  it("does not write over an ignored file of the worktree in the rebase", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(worktree, "notes"), "mine");
    writeFileSync(join(repo, "notes"), "theirs");
    git(repo, "add", "-f", "notes");
    git(repo, "commit", "-qm", "notes");
    expect(() => merge()).toThrow(expect.objectContaining({ message: expect.stringContaining("notes") }));
    expect(readFileSync(join(worktree, "notes"), "utf-8")).toBe("mine");
  });

  it("does not lose an ignored file that a commit of the branch adds and the next one deletes", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    commit(repo, "c", "main moved");
    writeFileSync(join(worktree, "notes"), "theirs");
    git(worktree, "add", "-f", "notes");
    git(worktree, "commit", "-qm", "add");
    git(worktree, "rm", "-q", "notes");
    git(worktree, "commit", "-qm", "delete");
    writeFileSync(join(worktree, "notes"), "mine");
    expect(() => merge()).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(readFileSync(join(worktree, "notes"), "utf-8")).toBe("mine");
  });

  it("does not lose an ignored file that a commit of the branch changes and the next one deletes", () => {
    commit(repo, "notes", "old");
    git(worktree, "rebase", "-q", "main");
    git(repo, "rm", "-q", "notes");
    git(repo, "commit", "-qm", "delete");
    commit(worktree, "notes", "theirs");
    git(worktree, "rm", "-q", "notes");
    git(worktree, "commit", "-qm", "delete");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(worktree, "notes"), "mine");
    expect(() => merge()).toThrow(expect.objectContaining({ message: expect.stringContaining("write over files") }));
    expect(readFileSync(join(worktree, "notes"), "utf-8")).toBe("mine");
  });

  it("merges a branch that needs no rebase and keeps a file private that it does not track any more", () => {
    git(worktree, "rm", "-q", "--cached", "a");
    git(worktree, "commit", "-qm", "untrack");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\na\n");
    writeFileSync(join(worktree, "a"), "mine");
    expect(merge()).toMatchObject({ merged: true });
    expect(readFileSync(join(worktree, "a"), "utf-8")).toBe("mine");
  });

  it("keeps an ignored file when main is merged into the branch already", () => {
    writeFileSync(join(worktree, "notes"), "theirs");
    git(worktree, "add", "-f", "notes");
    git(worktree, "commit", "-qm", "add");
    git(worktree, "rm", "-q", "notes");
    git(worktree, "commit", "-qm", "delete");
    commit(repo, "c", "main moved");
    git(worktree, "merge", "-q", "--no-edit", "main");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(worktree, "notes"), "mine");
    const tip = git(worktree, "rev-parse", "HEAD");
    expect(merge()).toMatchObject({ merged: true });
    expect(git(repo, "rev-parse", "main")).toBe(tip);
    expect(readFileSync(join(worktree, "notes"), "utf-8")).toBe("mine");
  });

  it("merges when both sides deleted a file that is private now", () => {
    commit(repo, "notes", "old");
    git(worktree, "rebase", "-q", "main");
    for (const dir of [repo, worktree]) {
      git(dir, "rm", "-q", "notes");
      git(dir, "commit", "-qm", `delete in ${dir}`);
    }
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(worktree, "notes"), "mine");
    expect(merge()).toMatchObject({ merged: true });
    expect(readFileSync(join(worktree, "notes"), "utf-8")).toBe("mine");
  });

  it("merges the branch and not a tag with its name", () => {
    git(repo, "tag", "task/one");
    commit(worktree, "c", "later");
    merge();
    expect(git(repo, "rev-parse", "refs/heads/main")).toBe(git(worktree, "rev-parse", "HEAD"));
  });

  it("merges when main deleted a file that is private now", () => {
    commit(repo, "notes", "old");
    git(worktree, "rebase", "-q", "main");
    git(repo, "rm", "-q", "notes");
    git(repo, "commit", "-qm", "delete");
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(repo, "notes"), "mine");
    expect(merge()).toMatchObject({ merged: true });
    expect(readFileSync(join(repo, "notes"), "utf-8")).toBe("mine");
  });

  it("merges a folder that becomes a file, and a file that becomes a folder", () => {
    mkdirSync(join(worktree, "dir"));
    commit(worktree, "dir/x", "x");
    git(repo, "merge", "-q", "--ff-only", "task/one");
    git(worktree, "rm", "-qr", "dir", "a");
    mkdirSync(join(worktree, "a"));
    commit(worktree, "a/x", "x");
    commit(worktree, "dir", "file");
    expect(merge()).toMatchObject({ merged: true });
  });

  it("does not delete an ignored file to make a folder", () => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".yaco/\nnotes\n");
    writeFileSync(join(repo, "notes"), "mine");
    mkdirSync(join(worktree, "notes"));
    writeFileSync(join(worktree, "notes", "x"), "theirs");
    git(worktree, "add", "-f", "notes/x");
    git(worktree, "commit", "-qm", "notes");
    expect(() => merge()).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(readFileSync(join(repo, "notes"), "utf-8")).toBe("mine");
  });

  it.each(["origin/main", "v1", "HEAD"])("refuses the base %s, which is no local branch", (base) => {
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "tag", "v1");
    expect(() => merge(base)).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });
});
