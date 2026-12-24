/** The folder and the branch of a session, read from the files of git. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPlace } from "../../src/lib/core/agent/providers/session-place.ts";

let root: string;
let repo: string;

function git(cwd: string, ...args: string[]): string {
  if (!cwd.startsWith(root)) throw new Error(`git outside of the test folder: ${cwd}`);
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf-8" }).trim();
}
const branchIn = async (path: string) => (await readPlace(path)).branch;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yaco-place-")));
  repo = join(root, "repo");
  mkdirSync(join(repo, "a", "b"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "one");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readPlace", () => {
  it("finds the branch from the root and from a folder in it, also after a switch", async () => {
    expect(await readPlace(repo)).toEqual({ path: repo, branch: "main" });
    git(repo, "switch", "-q", "-c", "task/chat-ux");
    expect(await branchIn(join(repo, "a", "b"))).toBe("task/chat-ux");
  });
  it("finds the branch of a linked worktree, not that of its repository", async () => {
    git(repo, "worktree", "add", "-q", "-b", "task/other", join(repo, "wt"));
    expect(await branchIn(join(repo, "wt"))).toBe("task/other");
    git(join(repo, "wt"), "config", "extensions.relativeWorktrees", "true");
    writeFileSync(join(repo, "wt", ".git"), "gitdir: ../.git/worktrees/wt\n");
    expect(await branchIn(join(repo, "wt"))).toBe("task/other");
  });
  it("gives a short commit when no branch is checked out", async () => {
    git(repo, "checkout", "-q", "--detach");
    expect(await branchIn(repo)).toBe(git(repo, "rev-parse", "HEAD").slice(0, 7));
  });
  it("gives none outside of a repository", async () => {
    mkdirSync(join(root, "plain"));
    expect(await readPlace(join(root, "plain"))).toEqual({ path: join(root, "plain"), branch: null });
  });
  it("gives none for a folder that is gone, though a parent is a repository", async () => {
    expect(await branchIn(join(repo, "gone"))).toBeNull();
  });
  it("reads no large file and does not wait for a pipe", async () => {
    const head = join(repo, ".git", "HEAD");
    writeFileSync(head, `ref: refs/heads/main\n${"x".repeat(5000)}`);
    expect(await branchIn(repo)).toBeNull();
    rmSync(head);
    execFileSync("mkfifo", [head]);
    expect(await branchIn(repo)).toBeNull();
  });
  it.each([
    ["is of the reftable format", "ref: refs/heads/.invalid\n"],
    ["holds something else", "what\n"],
  ])("gives none when HEAD %s", async (_name, head) => {
    writeFileSync(join(repo, ".git", "HEAD"), head);
    expect(await branchIn(repo)).toBeNull();
  });
});
