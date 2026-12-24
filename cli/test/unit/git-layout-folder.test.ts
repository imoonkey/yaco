import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cleanupMerged } from "../../src/lib/core/worktree/cleanup-merged.ts";
import { cleanupWorktree } from "../../src/lib/core/worktree/cleanup.ts";
import { createWorktree } from "../../src/lib/core/worktree/create.ts";
import { resolveRepoRoot, runGit } from "../../src/lib/core/worktree/git.ts";
import { oldGitDir } from "../helpers/old-git.ts";

const PATH = process.env["PATH"];
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "yaco-git-layout-")); });
afterEach(() => {
  process.env["PATH"] = PATH;
  rmSync(root, { recursive: true, force: true });
});

/** A folder in the layout of a git directory, whose config names a program. */
function plant(folder: string): void {
  for (const dir of ["objects", "refs/heads"]) mkdirSync(join(folder, dir), { recursive: true });
  writeFileSync(join(folder, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(folder, "program.sh"), `#!/bin/sh\ntouch '${join(root, "ran")}'\n`, { mode: 0o755 });
  writeFileSync(join(folder, "config"), `[core]
repositoryformatversion = 0
bare = false
worktree = .
fsmonitor = ${join(folder, "program.sh")}
`);
}

describe.each(["this git", "a git before 2.38"])("%s", (version) => {
  beforeEach(() => {
    if (version !== "this git") process.env["PATH"] = `${oldGitDir(root)}:${PATH}`;
  });

  it("runs no program that a folder in the layout of a git directory names", () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const folder = join(root, "docs");
    plant(folder);
    mkdirSync(join(folder, "sub"));
    symlinkSync(join(folder, "sub"), join(root, "link"));

    for (const cwd of [folder, join(folder, "sub"), join(root, "link")]) {
      expect(runGit(["ls-files", "--error-unmatch", "--", "x"], cwd).status).not.toBe(0);
      expect(runGit(["status", "--porcelain"], cwd).status).not.toBe(0);
    }
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("does not take a folder whose objects are elsewhere, or whose HEAD is a link, for a repository", () => {
    const shared = join(root, "shared");
    plant(shared);
    rmSync(join(shared, "HEAD"));
    symlinkSync("refs/heads/main", join(shared, "HEAD"));
    const folder = join(root, "docs");
    mkdirSync(folder);
    writeFileSync(join(folder, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(folder, "commondir"), "../shared\n");

    for (const cwd of [shared, folder]) expect(runGit(["status", "--porcelain"], cwd).status).not.toBe(0);
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("works in the git directory of a submodule and of a repository", () => {
    const lib = join(root, "lib");
    const app = join(root, "app");
    for (const repo of [lib, app]) execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: lib });
    execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "sub"], { cwd: app });

    for (const cwd of [join(app, ".git/modules/sub"), join(app, ".git")]) {
      expect(runGit(["rev-parse", "--git-path", "info/exclude"], cwd).status).toBe(0);
    }

    const module = join(app, ".git/modules/sub");
    expect(resolveRepoRoot(join(app, "sub"))).toBe(realpathSync(module));

    // The files of a worktree of the submodule are below `.git`, but they come from the repository.
    const tree = join(module, ".yaco/worktrees/task");
    execFileSync("git", ["worktree", "add", "-q", "-b", "task", tree], { cwd: module, stdio: "pipe" });
    plant(join(tree, "docs"));
    expect(runGit(["status", "--porcelain"], tree).status).toBe(0);
    expect(runGit(["status", "--porcelain"], join(tree, "docs")).status).toBe(128);
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("answers as git does when a .git above cannot be read", () => {
    const project = join(root, "project");
    mkdirSync(project);
    symlinkSync(".git", join(root, ".git"));
    expect(runGit(["rev-parse", "--show-toplevel"], project)).toMatchObject({ status: 128, stderr: expect.stringContaining("fatal") });
  });

  it("works in a repository, below it, and in a worktree inside a bare repository", () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
    const repo = join(root, "repo");
    mkdirSync(join(repo, "sub"), { recursive: true });
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "one");
    git(root, "clone", "-q", "--bare", repo, "bare.git");
    git(join(root, "bare.git"), "worktree", "add", "-q", "-b", "task", "tree");

    for (const cwd of [repo, join(repo, "sub"), join(root, "bare.git", "tree")]) {
      expect(runGit(["status", "--porcelain"], cwd)).toMatchObject({ status: 0, stdout: "" });
    }
  });

  it("makes and removes worktrees beside a bare repository in a subfolder", () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
    const seed = join(root, "seed");
    git(root, "init", "-q", seed);
    git(seed, "symbolic-ref", "HEAD", "refs/heads/main");
    git(seed, "commit", "-q", "--allow-empty", "-m", "one");
    const project = join(realpathSync(root), "project");
    git(root, "clone", "-q", "--bare", seed, join(project, ".bare"));
    writeFileSync(join(project, ".git"), "gitdir: ./.bare\n");
    git(project, "worktree", "add", "-q", "main");
    const main = join(project, "main");

    for (const cwd of [project, main]) {
      expect(resolveRepoRoot(cwd)).toBe(project);
      const path = join(project, ".yaco/worktrees/task");
      expect(createWorktree("task", { cwd })).toMatchObject({ path, reused: false });
      expect(createWorktree("task", { cwd })).toMatchObject({ path, reused: true });
      expect(cleanupMerged({ cwd }).worktrees.map((row) => row.path)).toContain(path);
      expect(cleanupWorktree("task", { cwd }).removed).toEqual({ worktree: true, branch: true });
    }

    plant(join(main, "docs"));
    expect(() => resolveRepoRoot(join(main, "docs"))).toThrow("has the layout of a git directory");
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("does not take the folder around a bare repository for its project", () => {
    const bare = join(realpathSync(root), "plain.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    // As git does for a hook.
    process.env["GIT_DIR"] = bare;
    try {
      expect(resolveRepoRoot(root)).toBe(bare);
    } finally {
      delete process.env["GIT_DIR"];
    }

    execFileSync("git", ["init", "-q", root]);
    const tree = join(root, "tree");
    mkdirSync(tree);
    writeFileSync(join(tree, ".git"), `gitdir: ${bare}\n`);
    expect(resolveRepoRoot(tree)).toBe(bare);
  });
});
