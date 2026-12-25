/** -> See: `doc/main/cli/plan.md` */

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ensureLine } from "../../lib/core/ensure-line.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { PLAN_DIR } from "../../lib/core/paths/index.ts";
import { ensureExcluded, runGit } from "../../lib/core/worktree/git.ts";

/** So that rg and fd search the plan: first the hidden parent, then the plan, which is excluded. */
const IGNORE_WHITELIST = ["!.yaco/", `!${PLAN_DIR}/`];

const DEFAULT_PLAN_GITIGNORE = ["poll.log", "poll.err", "_monitor.log", "*.lock"];

export interface PlanInitOptions {
  cwd?: string;
  remote?: string;
  force?: boolean;
}

export interface PlanInitResult {
  repoRoot: string;
  plan: string;
  planDir: string;
  initialized: boolean;
  gitignoreCreated: boolean;
  excludeUpdated: boolean;
  ignoreUpdated: boolean;
  remote: "none" | "added" | "unchanged" | "updated";
}

export function runPlanInit(opts: PlanInitOptions = {}): PlanInitResult {
  const cwd = resolve(opts.cwd ?? process.cwd());

  const topLevel = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (topLevel.status !== 0) {
    throw new CliError(
      ErrCode.ENV,
      `not in a git repository (cwd=${cwd}): ${topLevel.stderr.trim() || "git rev-parse failed"}`,
    );
  }
  const repoRoot = resolve(cwd, topLevel.stdout.trim());

  // In a plan repo, `--show-toplevel` gives that one and not the host.
  if (repoRoot.endsWith(`/${PLAN_DIR}`)) {
    throw new CliError(
      ErrCode.USAGE,
      `${repoRoot} is the plan repo itself — run 'yaco plan init' from the host repo root`,
    );
  }

  const plan = PLAN_DIR;
  const planDir = join(repoRoot, plan);

  if (rootGitignoreMatches(repoRoot, plan)) {
    throw new CliError(
      ErrCode.ENV,
      `the root .gitignore matches "${plan}" — it would be dimmed in the app and dropped from colocated-repo detection. Remove that entry; the plan repo is kept private via .git/info/exclude instead.`,
    );
  }

  const initialized = !existsSync(join(planDir, ".git"));
  if (initialized) {
    const r = runGit(["init", "--initial-branch=main", "--", plan], repoRoot);
    if (r.status !== 0) {
      throw new CliError(ErrCode.IO, `git init ${plan} failed: ${r.stderr.trim()}`);
    }
  }

  const planGitignore = join(planDir, ".gitignore");
  const gitignoreCreated = !existsSync(planGitignore);
  if (gitignoreCreated) {
    writeFileSync(planGitignore, DEFAULT_PLAN_GITIGNORE.join("\n") + "\n");
    if (initialized) commitGitignore(planDir);
  }

  const excludeUpdated = ensureExcluded(repoRoot, `/${plan}`);

  const ignorePath = join(repoRoot, ".ignore");
  const ignoreCreated = !existsSync(ignorePath);
  const ignoreUpdated = IGNORE_WHITELIST.map((line) => ensureLine(ignorePath, line)).some(Boolean);
  if (ignoreCreated) ensureExcluded(repoRoot, "/.ignore");

  const remote = opts.remote
    ? ensureRemote(planDir, opts.remote, opts.force ?? false)
    : "none";

  return {
    repoRoot,
    plan,
    planDir,
    initialized,
    gitignoreCreated,
    excludeUpdated,
    ignoreUpdated,
    remote,
  };
}

/** Else the app shows a change that the user did not make. Without a git identity it stays one. */
function commitGitignore(planDir: string): void {
  if (runGit(["add", "--", ".gitignore"], planDir).status !== 0) return;
  runGit(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "chore: start the plan repo", "--", ".gitignore"], planDir);
}

function rootGitignoreMatches(repoRoot: string, plan: string): boolean {
  const r = runGit(
    ["-c", "core.excludesFile=/dev/null", "check-ignore", "-v", "--", plan],
    repoRoot,
  );
  if (r.status !== 0) return false;
  const source = r.stdout.split(":")[0] ?? "";
  return source.endsWith(".gitignore");
}

function ensureRemote(planDir: string, url: string, force: boolean): PlanInitResult["remote"] {
  const existing = runGit(["remote", "get-url", "origin"], planDir);
  if (existing.status !== 0) {
    const add = runGit(["remote", "add", "origin", url], planDir);
    if (add.status !== 0) {
      throw new CliError(ErrCode.IO, `git remote add origin failed: ${add.stderr.trim()}`);
    }
    return "added";
  }
  if (existing.stdout.trim() === url) return "unchanged";
  if (!force) {
    throw new CliError(
      ErrCode.CONFLICT,
      `origin already set to ${existing.stdout.trim()} (not ${url}) — re-run with --force to replace it`,
    );
  }
  const set = runGit(["remote", "set-url", "origin", url], planDir);
  if (set.status !== 0) {
    throw new CliError(ErrCode.IO, `git remote set-url origin failed: ${set.stderr.trim()}`);
  }
  return "updated";
}

export function handlePlanInit(argv: string[], json: boolean, help: string): Result<unknown> {
  const opts: PlanInitOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return ok({ help });
    if (a === "--json") { json = true; continue; }
    if (a === "--force") { opts.force = true; continue; }
    if (a === "--remote" || a.startsWith("--remote=")) {
      const v = a.startsWith("--remote=") ? a.slice("--remote=".length) : argv[++i];
      if (v === undefined || v === "") throw new CliError(ErrCode.USAGE, "--remote requires a value");
      opts.remote = v;
      continue;
    }
    if (a === "--cwd" || a.startsWith("--cwd=")) {
      const v = a.startsWith("--cwd=") ? a.slice("--cwd=".length) : argv[++i];
      if (v === undefined || v === "") throw new CliError(ErrCode.USAGE, "--cwd requires a value");
      opts.cwd = v;
      continue;
    }
    throw new CliError(ErrCode.USAGE, `yaco plan init: unexpected argument '${a}'`);
  }

  const result = runPlanInit(opts);
  return dual(json, result, () => renderPlanInit(result));
}

function renderPlanInit(r: PlanInitResult): string {
  const lines = [
    `plan repo: ${r.planDir}`,
    `  ${r.initialized ? "git init (new repo)" : "already a repo"}`,
    `  .gitignore ${r.gitignoreCreated ? "created" : "kept"}`,
    `  info/exclude ${r.excludeUpdated ? "added /" + r.plan : "already excludes /" + r.plan}`,
    `  .ignore ${r.ignoreUpdated ? "updated" : "already whitelists"} ${IGNORE_WHITELIST.join(" ")}`,
  ];
  if (r.remote !== "none") lines.push(`  origin ${r.remote}`);
  return lines.join("\n") + "\n";
}
