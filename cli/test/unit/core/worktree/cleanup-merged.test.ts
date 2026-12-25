/** `yaco worktree cleanup --merged` on throwaway repos. Each path that a test
 *  changes or permits the command to delete is below one `mktemp` root. */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cleanupWorktree } from "../../../../src/lib/core/worktree/cleanup.ts";
import { cleanupMerged, type MergedRow } from "../../../../src/lib/core/worktree/cleanup-merged.ts";
import { runCli } from "../../../helpers/cli-process.ts";

const PREFIX = `${realpathSync(tmpdir())}${sep}yaco-cleanup-merged-`;
let root = "";
let repo = "";
const savedHome = process.env["YACO_HOME"];
const savedSessions = process.env["YACO_AGENT_SESSIONS_DIR"];

function inRoot(path: string): string {
  if (!root.startsWith(PREFIX) || !path.startsWith(`${root}${sep}`)) {
    throw new Error(`refusing fixture path '${path}' outside '${root}'`);
  }
  return path;
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: inRoot(cwd), encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const write = (path: string, body = "x\n"): void => writeFileSync(inRoot(path), body);

function commit(dir: string, file: string): void {
  write(join(dir, file));
  git(dir, "add", "--", file);
  git(dir, "commit", "-qm", file);
}

/** A worktree of yaco, with one commit unless `file` is null. */
function worktree(slug: string, base = "main", file: string | null = `${slug}.txt`): string {
  const dir = join(repo, ".yaco/worktrees", slug);
  git(repo, "worktree", "add", "-q", "-b", `task/${slug}`, dir, base);
  if (file) commit(dir, file);
  return dir;
}

function mergedWorktree(slug: string): string {
  const dir = worktree(slug);
  git(repo, "merge", "-q", "--no-edit", `task/${slug}`);
  return dir;
}

function session(handle: string, body: string): void {
  const dir = join(root, "home/sessions");
  mkdirSync(inRoot(dir), { recursive: true });
  write(join(dir, `${handle}.json`), body);
}

const hasBranch = (branch: string): boolean => git(repo, "branch", "--list", branch) !== "";

function row(slug: string, opts: { base?: string; run?: boolean; cwd?: string } = {}): MergedRow {
  inRoot(repo);
  return cleanupMerged({ cwd: repo, ...opts }).worktrees.find((candidate) => candidate.slug === slug)!;
}

/** A run must keep it for this reason, and leave the folder and the branch. */
function expectKept(slug: string, reason: RegExp | string, opts: { base?: string; cwd?: string } = {}): void {
  const kept = row(slug, { ...opts, run: true });
  expect(kept).toMatchObject({ action: "keep", reason: expect.stringMatching(reason) });
  expect(kept.removed).toBeUndefined();
  expect(existsSync(kept.path)).toBe(true);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(PREFIX));
  repo = join(root, "repo");
  mkdirSync(inRoot(repo));
  process.env["YACO_HOME"] = join(root, "home");
  delete process.env["YACO_AGENT_SESSIONS_DIR"];
  git(repo, "init", "-q", "--initial-branch=main");
  git(repo, "config", "user.email", "test@test.invalid");
  git(repo, "config", "user.name", "Test");
  write(join(repo, ".gitignore"), ".env*\n/.yaco/\ndist/\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-qm", "seed");
});

afterEach(() => {
  if (!root.startsWith(PREFIX)) throw new Error(`refusing to delete ${root}`);
  rmSync(root, { recursive: true, force: true });
  if (savedHome === undefined) delete process.env["YACO_HOME"];
  else process.env["YACO_HOME"] = savedHome;
  if (savedSessions !== undefined) process.env["YACO_AGENT_SESSIONS_DIR"] = savedSessions;
});

describe("worktree cleanup --merged", () => {
  it("previews by default, and a run deletes the folder and the branch", () => {
    const dir = mergedWorktree("done");
    expect(row("done")).toMatchObject({ action: "delete", reason: "merged into main" });
    expect(existsSync(dir)).toBe(true);
    expect(hasBranch("task/done")).toBe(true);

    expect(row("done", { run: true }).removed).toEqual({ worktree: true, branch: true });
    expect(existsSync(dir)).toBe(false);
    expect(hasBranch("task/done")).toBe(false);
  });

  it("leaves the shared plan intact behind the plan link", () => {
    const dir = mergedWorktree("linked");
    mkdirSync(inRoot(join(repo, ".yaco/plan")), { recursive: true });
    write(join(repo, ".yaco/plan/tasks.json"), "tasks\n");
    mkdirSync(inRoot(join(dir, ".yaco")));
    symlinkSync("../../../plan", inRoot(join(dir, ".yaco/plan")));

    expect(row("linked", { run: true }).removed).toEqual({ worktree: true, branch: true });
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(join(repo, ".yaco/plan/tasks.json"), "utf-8")).toBe("tasks\n");
  });

  it("compares with the base that the caller names, and keeps the base", () => {
    const milestone = worktree("milestone");
    const leaf = worktree("leaf", "task/milestone");
    git(milestone, "merge", "-q", "--ff-only", "task/leaf");
    expectKept("leaf", /^not merged into main \(2 commits\)$/);

    expectKept("milestone", "it is the base", { base: "task/milestone" });
    expect(existsSync(leaf)).toBe(false);
    expect(hasBranch("task/leaf")).toBe(false);
    expect(hasBranch("task/milestone")).toBe(true);
  });

  it("keeps two unmerged branches at one commit", () => {
    worktree("one");
    git(repo, "worktree", "add", "-q", "-b", "task/two", join(repo, ".yaco/worktrees/two"), "task/one");
    expectKept("one", /^not merged/);
    expectKept("two", /^not merged/);
  });

  it("keeps a new worktree, also after main moved", () => {
    worktree("fresh", "main", null);
    commit(repo, "later.txt");
    expectKept("fresh", "no commits of its own");
  });

  it("keeps changed files and untracked files, also when the config hides them", () => {
    write(join(mergedWorktree("changed"), "changed.txt"), "edit\n");
    write(join(mergedWorktree("untracked"), "new.txt"));
    git(repo, "config", "status.showUntrackedFiles", "no");
    expectKept("changed", "uncommitted or untracked files");
    expectKept("untracked", "uncommitted or untracked files");
  });

  it.each(["--skip-worktree", "--assume-unchanged"])("keeps an edit that git hides with %s", (flag) => {
    const dir = mergedWorktree("hidden");
    git(dir, "update-index", flag, "hidden.txt");
    write(join(dir, "hidden.txt"), "local\n");
    expectKept("hidden", "skip-worktree or assume-unchanged files");
  });

  it("keeps a worktree with a folder that git cannot read", () => {
    const dir = join(mergedWorktree("private"), "priv");
    mkdirSync(inRoot(dir));
    write(join(dir, "note.txt"));
    chmodSync(inRoot(dir), 0o300);
    try {
      expectKept("private", /^cannot read its state/);
    } finally {
      chmodSync(inRoot(dir), 0o700);
    }
  });

  it("keeps a branch without a reflog, and a branch with another checkout", () => {
    mergedWorktree("no-reflog");
    git(repo, "reflog", "expire", "--expire=all", "refs/heads/task/no-reflog");
    mergedWorktree("twice");
    git(repo, "worktree", "add", "-q", "-f", join(root, "second"), "task/twice");
    expectKept("no-reflog", /^no reflog/);
    expectKept("twice", "its branch has another checkout");
  });

  it("keeps worktrees behind a symlink", () => {
    const dir = mergedWorktree("moved-away");
    renameSync(inRoot(join(repo, ".yaco/worktrees")), inRoot(join(root, "elsewhere")));
    symlinkSync(join(root, "elsewhere"), inRoot(join(repo, ".yaco/worktrees")));
    expectKept("moved-away", "its path goes through a symlink", { cwd: dir });
  });

  it.each([[[]], [["--bare"]]])("keeps an ignored folder that is a git repository %j", (flags) => {
    const dist = join(mergedWorktree("nested"), "dist");
    mkdirSync(inRoot(dist));
    git(dist, "init", "-q", ...flags);
    expectKept("nested", "an ignored folder can be a git repository");
  });

  it("deletes the .env file that a package ships", () => {
    write(join(repo, ".git/info/exclude"), "node_modules\n");
    const dir = mergedWorktree("installed");
    mkdirSync(inRoot(join(dir, "node_modules/dep")), { recursive: true });
    write(join(dir, "node_modules/dep/.env.example"));
    expect(row("installed", { run: true }).removed).toEqual({ worktree: true, branch: true });
  });

  it("keeps a real .env file at any depth, but not a link or other ignored files", () => {
    const nested = mergedWorktree("nested-env");
    mkdirSync(inRoot(join(nested, "app/server")), { recursive: true });
    write(join(nested, "app/server/.env.local"));
    const linked = mergedWorktree("linked-env");
    write(join(repo, ".env"));
    symlinkSync(join(repo, ".env"), inRoot(join(linked, ".env")));
    mkdirSync(inRoot(join(linked, "dist")));
    write(join(linked, "dist/out.js"));

    expectKept("nested-env", "has a local .env file");
    expect(existsSync(linked)).toBe(false);
    expect(existsSync(join(repo, ".env"))).toBe(true);
  });

  it.each([["plain", false], ["with its own git", true], ["empty", null]])("keeps a local plan folder (%s)", (_name, nestedRepo) => {
    const plan = join(mergedWorktree("local-plan"), ".yaco/plan");
    mkdirSync(inRoot(plan), { recursive: true });
    if (nestedRepo !== null) write(join(plan, "tasks.json"));
    if (nestedRepo) git(plan, "init", "-q");
    expectKept("local-plan", "has a local plan folder");
  });

  it.each(["idle", "processing", "crashed"])("keeps a worktree with a session that is %s", (status) => {
    const dir = mergedWorktree("busy");
    mergedWorktree("busy-old"); // a path with the same start is not in it
    session("w-busy", JSON.stringify({ handle: "w-busy", sessionPath: join(dir, "app"), status }));
    expectKept("busy", "session w-busy works there");
    expect(existsSync(join(repo, ".yaco/worktrees/busy-old"))).toBe(false);
  });

  it("finds a session through a link, also when its folder is gone", () => {
    const dir = mergedWorktree("aliased");
    symlinkSync(dir, inRoot(join(root, "alias")));
    session("w-gone", JSON.stringify({ handle: "w-gone", sessionPath: join(root, "alias/gone"), status: "crashed" }));
    expectKept("aliased", "session w-gone works there");
  });

  it("follows a link in a session path before the '..' after it", () => {
    const dir = mergedWorktree("dotted");
    mkdirSync(inRoot(join(dir, "dist")));
    symlinkSync(join(dir, "dist"), inRoot(join(root, "alias")));
    session("w-dots", JSON.stringify({ handle: "w-dots", sessionPath: `${join(root, "alias")}/..`, status: "idle" }));
    expectKept("dotted", "session w-dots works there");
  });

  it("keeps all worktrees when the sessions folder cannot be read", () => {
    mergedWorktree("done");
    session("w-x", "{}");
    chmodSync(inRoot(join(root, "home")), 0o000);
    try {
      expectKept("done", /^cannot read its state: EACCES/);
    } finally {
      chmodSync(inRoot(join(root, "home")), 0o700);
    }
  });

  it("keeps all worktrees when a session state cannot be read: a dangling link", () => {
    mergedWorktree("done");
    mkdirSync(inRoot(join(root, "home/sessions")), { recursive: true });
    symlinkSync("nowhere", inRoot(join(root, "home/sessions/dangle.json")));
    expectKept("done", /cannot read the session state/);
  });

  it("keeps all worktrees when a session state cannot be read", () => {
    mergedWorktree("done");
    session("broken", "{");
    expectKept("done", /cannot read the session state/);
  });

  it("keeps a lock, a detached HEAD, an external path, a missing folder and the current directory", () => {
    git(repo, "worktree", "lock", mergedWorktree("locked"));
    git(mergedWorktree("detached"), "checkout", "-q", "--detach");
    git(repo, "worktree", "add", "-q", "-b", "task/external", join(root, "external"));
    const missing = mergedWorktree("missing");
    rmSync(inRoot(missing), { recursive: true });
    const here = mergedWorktree("here");

    expectKept("locked", "locked in git", { cwd: here });
    const rows = Object.fromEntries(cleanupMerged({ cwd: here, run: true }).worktrees.map((r) => [r.slug, r.reason]));
    expect(rows).toEqual({
      locked: "locked in git",
      detached: "not on the branch task/detached",
      external: "not in the worktree folder of yaco",
      missing: "its folder is missing",
      here: "the current directory is in it",
    });
    expect(hasBranch("task/missing")).toBe(true);
  });

  it("stops before the first deletion when the list of git cannot be read", () => {
    const dir = mergedWorktree("done");
    git(repo, "worktree", "add", "-q", "--detach", join(root, "two\n\nlines"));
    expect(() => row("done", { run: true })).toThrow(/git worktree list/);
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps the branch when it moves during the deletion, and exits 1", () => {
    const dir = mergedWorktree("moved");
    // A git that adds a commit to the branch immediately after the folder is removed.
    const bin = join(root, "bin");
    mkdirSync(inRoot(bin));
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
    writeFileSync(inRoot(join(bin, "git")), `#!/bin/sh
"${real}" "$@" || exit $?
case "$*" in *"worktree remove"*)
  "${real}" update-ref refs/heads/task/moved "$("${real}" commit-tree -p task/moved -m late "task/moved^{tree}")" ;;
esac
`, { mode: 0o755 });

    const r = runCli(["worktree", "cleanup", "--merged", "--yes", "--json"], {
      cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` },
    });
    expect(r.status).toBe(1);
    const { error } = JSON.parse(r.stderr) as { error: { code: string; details: { worktrees: MergedRow[] } } };
    expect(error.code).toBe("CONFLICT");
    expect(error.details.worktrees[0]).toMatchObject({ slug: "moved", removed: { worktree: true, branch: false } });
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, "log", "-1", "--format=%s", "task/moved")).toBe("late");
  });

  it("shows the preview as text, and refuses flags that do not go together", () => {
    mergedWorktree("done");
    worktree("open");
    const yaco = (...args: string[]) => runCli(["worktree", "cleanup", ...args], { cwd: repo, env: { ...process.env } });
    const preview = yaco("--merged");
    expect(preview.status).toBe(0);
    expect(preview.stdout).toBe(
      "delete   done  merged into main\n" +
      "keep     open  not merged into main (1 commits)\n" +
      "1 to delete, 1 to keep. Run again with --yes to delete.\n",
    );
    for (const args of [["--merged", "done"], ["--merged", "--force"], ["done", "--yes"], ["--yes"]]) {
      expect(yaco(...args).status, args.join(" ")).toBe(2);
    }
    expect(yaco("--merged", "--base", "nope").status).toBe(1);
    expect(yaco("--merged", "--base", "main@{0}").status).toBe(1);
    expect(existsSync(join(repo, ".yaco/worktrees/done"))).toBe(true);
  });
});

describe("worktree cleanup <slug>", () => {
  it("takes the slug also after --force", () => {
    const r = runCli(["worktree", "cleanup", "--force", "none", "--json"], { cwd: repo, env: { ...process.env } });
    expect(JSON.parse(r.stdout).data).toMatchObject({ slug: "none", removed: { worktree: false, branch: false } });
  });

  function expectRefused(slug: string, reason: RegExp): void {
    const dir = join(repo, ".yaco/worktrees", slug);
    expect(() => cleanupWorktree(slug, { cwd: inRoot(repo) })).toThrow(reason);
    expect(existsSync(dir)).toBe(true);
    expect(hasBranch(`task/${slug}`)).toBe(true);
    expect(cleanupWorktree(slug, { cwd: repo, force: true }).removed).toEqual({ worktree: true, branch: true });
    expect(existsSync(dir)).toBe(false);
  }

  it("keeps an ignored .env file, also in a subfolder, without --force", () => {
    const dir = mergedWorktree("secret");
    mkdirSync(inRoot(join(dir, "app")));
    write(join(dir, "app/.env.local"));
    expectRefused("secret", /has a local \.env file.*--force/);
  });

  it("keeps a worktree where a session works, without --force", () => {
    const dir = mergedWorktree("busy");
    session("worker", JSON.stringify({ handle: "worker", provider: "claude", sessionPath: join(dir, "app"), status: "idle", createdAt: "2026-01-01T00:00:00Z" }));
    expectRefused("busy", /session worker works there.*--force/);
  });

  it("names all the reasons, because --force goes past all of them", () => {
    const dir = worktree("much");
    write(join(dir, ".env"));
    write(join(dir, "much.txt"), "edited\n");
    expectRefused("much", /uncommitted or untracked files; has a local \.env file: \.env\..*--force.*not merged/);
  });

  it.each([
    ["an untracked file that the git config hides", (dir: string) => {
      git(repo, "config", "status.showUntrackedFiles", "no");
      write(join(dir, "notes.md"));
    }],
    ["an edit that the index hides", (dir: string) => {
      git(dir, "update-index", "--assume-unchanged", "hidden.txt");
      write(join(dir, "hidden.txt"), "edited\n");
    }],
    ["a session state that cannot be read", () => session("broken", "{")],
  ])("keeps %s, without --force", (_name, change) => {
    change(mergedWorktree("hidden"));
    expectRefused("hidden", /is kept: /);
  });

  it("deletes other ignored files and a link to a shared .env", () => {
    const dir = mergedWorktree("plain");
    mkdirSync(inRoot(join(dir, "dist")));
    write(join(dir, "dist/out.js"));
    write(join(repo, ".env"));
    symlinkSync(join(repo, ".env"), inRoot(join(dir, ".env")));
    expect(cleanupWorktree("plain", { cwd: repo }).removed).toEqual({ worktree: true, branch: true });
    expect(existsSync(join(repo, ".env"))).toBe(true);
  });
});

describe("cleanup <slug> --base", () => {
  const clean = (slug: string, base?: string) => cleanupWorktree(slug, { cwd: inRoot(repo), base });

  it("deletes a leaf that is merged into the named branch only", () => {
    const milestone = worktree("milestone");
    const leaf = worktree("leaf", "task/milestone");
    git(milestone, "merge", "-q", "--no-edit", "task/leaf");

    expect(clean("leaf", "task/milestone").removed).toEqual({ worktree: true, branch: true });
    expect(existsSync(leaf)).toBe(false);
    expect(hasBranch("task/leaf")).toBe(false);
  });

  it("refuses before it deletes something", () => {
    const dir = worktree("leaf");
    expect(() => clean("leaf", "main")).toThrow(/not merged into main/);
    expect(() => clean("leaf", "task/leaf")).toThrow(/itself/);
    git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/task/leaf");
    expect(() => clean("leaf", "alias")).toThrow(/itself/);
    for (const base of ["nope", "", "task/leaf^0", "task/leaf~0", "task/leaf@{0}"]) {
      expect(() => clean("leaf", base)).toThrow(/not a local branch/);
    }
    expect(existsSync(dir)).toBe(true);
    expect(hasBranch("task/leaf")).toBe(true);
  });

  it("keeps a commit that comes while the worktree goes", () => {
    const dir = mergedWorktree("leaf");
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
    const bin = inRoot(join(root, "bin"));
    mkdirSync(bin);
    write(join(bin, "git"), `#!/bin/sh
"${real}" "$@" || exit
case "$*" in *"worktree remove"*)
  "${real}" update-ref refs/heads/task/leaf "$("${real}" commit-tree -p task/leaf -m late 'task/leaf^{tree}')";;
esac
`);
    chmodSync(join(bin, "git"), 0o755);
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path}`;
    try {
      expect(() => clean("leaf", "main")).toThrow(/worktree is removed, but task\/leaf is not merged into main/);
    } finally {
      process.env["PATH"] = path;
    }
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, "log", "-1", "--format=%s", "task/leaf")).toBe("late");
  });

  it("keeps both when the branch has another checkout, and gives no advice", () => {
    const dir = mergedWorktree("leaf");
    git(dir, "switch", "-qc", "foo");
    git(repo, "worktree", "add", "-q", inRoot(join(root, "other")), "task/leaf");
    for (const opts of [{ base: "main" }, {}, { force: true }]) {
      expect(() => cleanupWorktree("leaf", { cwd: repo, ...opts })).toThrow(/^(?!.*--force).*task\/leaf .*other/s);
      expect(existsSync(dir)).toBe(true);
    }
  });

  it("deletes both when another checkout of the branch was deleted by hand", () => {
    const dir = mergedWorktree("leaf");
    git(dir, "switch", "-qc", "foo");
    const other = inRoot(join(root, "other"));
    git(repo, "worktree", "add", "-q", other, "task/leaf");
    rmSync(other, { recursive: true });
    expect(clean("leaf", "main").removed).toEqual({ worktree: true, branch: true });
  });

  it("deletes nothing when git cannot remove another checkout of the branch", () => {
    const dir = mergedWorktree("leaf");
    git(dir, "switch", "-qc", "foo");
    const other = inRoot(join(root, "other"));
    git(repo, "worktree", "add", "-q", other, "task/leaf");
    rmSync(inRoot(join(other, ".git")));
    expect(() => clean("leaf", "main")).toThrow(/task\/leaf .*other/s);
    expect(existsSync(dir)).toBe(true);
  });

  it.each([false, true])("leaves the entry of another worktree whose folder is away, own folder gone: %s", (ownGone) => {
    const dir = mergedWorktree("leaf");
    const other = inRoot(join(root, "other"));
    const away = inRoot(join(root, "away"));
    git(repo, "worktree", "add", "-q", "--detach", other);
    commit(other, "only-here.txt");
    renameSync(other, away);
    if (ownGone) rmSync(inRoot(dir), { recursive: true });
    expect(clean("leaf", "main").removed).toEqual({ worktree: !ownGone, branch: true });
    expect(git(repo, "worktree", "list")).not.toContain("leaf");
    renameSync(away, other);
    expect(git(other, "log", "-1", "--format=%s")).toBe("only-here.txt");
  });

  it.each([false, true])("own folder gone, with a commit that only its detached HEAD has, --force: %s", (force) => {
    const dir = mergedWorktree("leaf");
    git(dir, "checkout", "-q", "--detach");
    commit(dir, "only-here.txt");
    const away = inRoot(join(root, "away"));
    renameSync(dir, away);
    const run = () => cleanupWorktree("leaf", { cwd: repo, base: "main", force });
    if (force) {
      expect(run().removed).toEqual({ worktree: false, branch: true });
      return;
    }
    expect(run).toThrow(/has 1 commits that are on no branch/);
    expect(hasBranch("task/leaf")).toBe(true);
    renameSync(away, dir);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("only-here.txt");
  });

  it("without --base, an unmerged branch keeps its worktree, as in --merged", () => {
    const dir = worktree("leaf");
    expect(row("leaf")).toMatchObject({ action: "keep", reason: expect.stringMatching(/not merged into main/) });
    expect(() => clean("leaf")).toThrow(/not merged into main.*git pull.*--base <branch>/);
    expect(existsSync(dir)).toBe(true);
    expect(hasBranch("task/leaf")).toBe(true);
  });

  it("without --base, compares with main and not with the branch of the primary checkout", () => {
    const dir = worktree("leaf");
    git(repo, "switch", "-qc", "dev");
    git(repo, "merge", "-q", "--no-edit", "task/leaf");
    expect(() => clean("leaf")).toThrow(/not merged into main/);
    expect(existsSync(dir)).toBe(true);
    expect(clean("leaf", "dev").removed).toEqual({ worktree: true, branch: true });
  });
});
