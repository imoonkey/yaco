/** The output of gh is captured: stdout is for the envelope. */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";

import { CliError, ErrCode } from "../errors.ts";

const PR_URL_RE = /https:\/\/[A-Za-z0-9.\-]+\/[A-Za-z0-9_.\-]+\/[A-Za-z0-9_.\-]+\/pull\/\d+/;

interface PRCreateArgs {
  cwd: string;
  base: string;
  branch: string;
}

export function createPullRequest(args: PRCreateArgs): { url: string; existed: boolean } {
  const r: SpawnSyncReturns<string> = spawnSync(
    "gh",
    ["pr", "create", "--base", args.base, "--head", args.branch, "--fill"],
    {
      encoding: "utf-8",
      cwd: args.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new CliError(ErrCode.ENV, "gh CLI not found on PATH (required for --mode pr)");
    }
    throw new CliError(ErrCode.IO, `gh pr create spawn failed: ${r.error.message}`);
  }
  const url = (stdout.match(PR_URL_RE) ?? stderr.match(PR_URL_RE))?.[0];
  if (r.status !== 0) {
    // The push before this gave it the new commits.
    if (url && stderr.includes("already exists")) return { url, existed: true };
    throw new CliError(
      ErrCode.IO,
      `gh pr create failed (exit ${r.status}): ${(stderr.trim() || stdout.trim() || "no output")}`,
    );
  }
  if (!url) {
    throw new CliError(
      ErrCode.INVALID,
      `gh pr create succeeded but no PR URL was found in its output`,
    );
  }
  return { url, existed: false };
}
