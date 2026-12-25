/** What `merge` refuses, on real git repositories. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupWorktree } from "../../../../src/lib/core/worktree/cleanup.ts";
import { createWorktree } from "../../../../src/lib/core/worktree/create.ts";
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

describe("the base of a worktree", () => {
  const made = (slug: string, base?: string) => {
    const { path } = createWorktree(slug, { base, cwd: repo });
    commit(path, slug, "work");
    return path;
  };

  it("is where it began: a leaf of a milestone does not go to main", () => {
    const milestone = made("milestone");
    made("leaf", "task/milestone");
    const main = git(repo, "rev-parse", "main");
    expect(mergeWorktree("leaf", { mode: "local", cwd: repo })).toMatchObject({ base: "task/milestone", commits: 1 });
    expect(git(repo, "rev-parse", "main")).toBe(main);
    // In the checkout that has the base, thus the primary one stays on its branch.
    expect(readFileSync(join(milestone, "leaf"), "utf-8")).toBe("work");
    expect(git(repo, "branch", "--show-current")).toBe("main");
    expect(cleanupWorktree("leaf", { cwd: repo }).removed).toEqual({ worktree: true, branch: true });
  });

  it("stays after a git hook failed the first create, and a create with another --base changes it", () => {
    made("milestone");
    const hook = join(repo, ".git", "hooks", "post-checkout");
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(() => made("leaf", "task/milestone")).toThrow(/worktree add failed/);
    git(repo, "branch", "task/again", "task/milestone");
    expect(() => made("again", "task/milestone")).toThrow(/worktree add failed/);
    rmSync(hook);
    made("again");
    expect(mergeWorktree("again", { mode: "local", cwd: repo })).toMatchObject({ base: "task/milestone" });
    made("leaf");
    expect(mergeWorktree("leaf", { mode: "local", cwd: repo })).toMatchObject({ base: "task/milestone" });
    createWorktree("leaf", { base: "main", cwd: repo });
    expect(mergeWorktree("leaf", { mode: "local", cwd: repo })).toMatchObject({ base: "main" });
  });

  it("refuses when the checkout of the base has changes", () => {
    const milestone = made("milestone");
    made("leaf", "task/milestone");
    writeFileSync(join(milestone, "draft"), "x");
    expect(() => mergeWorktree("leaf", { mode: "local", cwd: repo })).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining(milestone) }));
  });

  it("gone: a merge refuses, a cleanup takes main", () => {
    const milestone = made("milestone");
    made("leaf", "task/milestone");
    git(repo, "merge", "-q", "--ff-only", "task/leaf");
    git(repo, "worktree", "remove", milestone);
    git(repo, "branch", "-qD", "task/milestone");
    expect(() => mergeWorktree("leaf", { mode: "local", cwd: repo })).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(cleanupWorktree("leaf", { cwd: repo }).removed.branch).toBe(true);
  });
});

describe("what a merge says", () => {
  it("names the files in conflict and what to do, and not the hints of a rebase that is taken back", () => {
    commit(worktree, "a", "mine");
    commit(repo, "a", "theirs");
    let message = "";
    try { merge(); } catch (error) { message = (error as Error).message; }
    expect(message).toContain("conflicts with main in a.");
    expect(message).toContain(worktree);
    expect(message).not.toContain("--continue");
    expect(git(worktree, "branch", "--show-current")).toBe("task/one");
  });

  it("tells the branch that the primary checkout left, and a merge of nothing", () => {
    git(repo, "checkout", "-q", "-b", "side");
    expect(merge()).toMatchObject({ commits: 1, switchedFrom: "side" });
    const again = merge();
    expect(again).toMatchObject({ commits: 0 });
    expect(again).not.toHaveProperty("switchedFrom");
  });
});

describe("cleanup after a squash merge", () => {
  const squash = () => { git(repo, "merge", "-q", "--squash", "task/one"); git(repo, "commit", "-qm", "one (#1)"); };
  const cleanup = () => cleanupWorktree("one", { cwd: repo });

  it("needs no --force when the base has all changes of the branch", () => {
    commit(worktree, "b", "more");
    squash();
    commit(repo, "other", "later");
    expect(cleanup().removed).toEqual({ worktree: true, branch: true });
  });

  it("keeps a commit that comes after the last check, and drops the upstream with the branch", () => {
    git(repo, "config", "branch.task/one.merge", "refs/heads/task/one");
    squash();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    const late = git(worktree, "commit-tree", "-p", "task/one", "-m", "late", "task/one^{tree}");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh
case "$*" in *"update-ref --no-deref -d"*) "${real}" -C "${repo}" update-ref refs/heads/task/one ${late};; esac
exec "${real}" "$@"
`, { mode: 0o755 });
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path}`;
    try {
      expect(cleanup).toThrow(/the worktree is removed, but task\/one stays/);
    } finally {
      process.env["PATH"] = path;
    }
    expect(git(repo, "rev-parse", "task/one")).toBe(late);
    git(repo, "update-ref", "refs/heads/task/one", `${late}^`);
    expect(cleanup().removed.branch).toBe(true);
    expect(() => git(repo, "config", "branch.task/one.merge")).toThrow();
  });

  it("keeps a change that a merge driver would drop", () => {
    commit(repo, ".gitattributes", "b merge=ours");
    git(repo, "config", "merge.ours.driver", "true");
    commit(repo, "b", "different");
    expect(cleanup).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining("not merged") }));
  });

  it("keeps a branch with a commit after it, and changed files", () => {
    squash();
    writeFileSync(join(worktree, "new"), "x");
    expect(cleanup).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining("untracked") }));
    commit(worktree, "new", "x");
    expect(cleanup).toThrow(expect.objectContaining({ code: "CONFLICT", message: expect.stringContaining("not merged") }));
  });
});
