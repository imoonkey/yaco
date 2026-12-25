import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { CliError, ErrCode } from "../errors.ts";
import { baseRef, defaultBase, getMergeBase, isDirty, runGit } from "../worktree/git.ts";

export type GateStatus = "pass" | "fail" | "skip";

export interface GateChecks {
  verify: GateStatus;
  doc: GateStatus;
  review: GateStatus;
  qa: GateStatus;
}

export interface GateData {
  base: string;
  sha: string;
  checks: GateChecks;
  dirty: boolean;
}

export interface GateResult {
  ok: boolean;
  data: GateData;
}

export interface RunGateOptions {
  base?: string;
  stderr?: "inherit" | "ignore";
}

/** Not `resolveRepoRoot`, which gives the primary checkout: gate.sh compares the tree it lies in. */
function worktreeRoot(cwd: string): string {
  const r = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (r.status !== 0) {
    throw new CliError(
      ErrCode.ENV,
      `not in a git repository (cwd=${cwd}): ${r.stderr.trim() || "git rev-parse failed"}`,
    );
  }
  return r.stdout.trim();
}

/** Only a short part goes into the error: the output can hold private data. */
function parseChecks(stdout: string): GateChecks {
  const lines = stdout.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
  const last = lines[lines.length - 1];
  if (last === undefined) {
    throw new CliError(
      ErrCode.INTERNAL,
      "gate.sh produced no checks JSON on stdout (its progress goes to stderr)",
    );
  }
  const snippet = last.length > 200 ? `${last.slice(0, 200)}…` : last;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    throw new CliError(ErrCode.INTERNAL, `gate.sh last stdout line is not JSON: ${snippet}`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new CliError(ErrCode.INTERNAL, `gate.sh JSON is not an object: ${snippet}`);
  }
  const obj = parsed as Record<string, unknown>;
  const pick = (name: keyof GateChecks): GateStatus => {
    const v = obj[name];
    if (v === "pass" || v === "fail" || v === "skip") return v;
    throw new CliError(ErrCode.INTERNAL, `gate.sh check '${name}' missing/invalid: ${snippet}`);
  };
  return { verify: pick("verify"), doc: pick("doc"), review: pick("review"), qa: pick("qa") };
}

export function findGateScript(cwd: string): string | null {
  const r = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (r.status !== 0) return null;
  const script = join(r.stdout.trim(), "scripts", "gate.sh");
  return existsSync(script) ? script : null;
}

export function headSha(root: string): string {
  const r = runGit(["rev-parse", "--verify", "--quiet", "HEAD"], root);
  return r.status === 0 ? r.stdout.trim() : "";
}

export function runGate(cwd: string, opts: RunGateOptions = {}): GateResult {
  const root = worktreeRoot(cwd);
  if (opts.base !== undefined && runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", `${opts.base}^{commit}`], root).status !== 0) {
    throw new CliError(ErrCode.NOT_FOUND, `--base ${opts.base} is no commit of this repository`);
  }

  const script = join(root, "scripts", "gate.sh");
  const sha = headSha(root);
  const dirtyAtStart = isDirty(root);
  if (!existsSync(script)) {
    const checks: GateChecks = { verify: "skip", doc: "skip", review: "skip", qa: "skip" };
    return { ok: true, data: { base: opts.base ?? sha, sha, checks, dirty: dirtyAtStart } };
  }
  if (sha === "") {
    throw new CliError(ErrCode.ENV, `no commit to gate yet in ${root} (HEAD is unborn)`);
  }
  const base = opts.base ?? getMergeBase(root, "HEAD", baseRef(root, defaultBase(root)));

  // Never `pipe` stderr: the output of verify.sh is larger than maxBuffer, and spawnSync then kills
  // a valid run with ENOBUFS.
  const r = spawnSync(script, [base], {
    cwd: root,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", opts.stderr ?? "inherit"],
  });
  if (r.error) {
    throw new CliError(ErrCode.IO, `failed to run ${script}: ${r.error.message}`);
  }

  const checks = parseChecks(r.stdout ?? "");
  // The checks read the files, not the commit: a change that was there at the start counts.
  const dirty = dirtyAtStart || isDirty(root);
  const ok = Object.values(checks).every((s) => s !== "fail");

  return { ok, data: { base, sha, checks, dirty } };
}
