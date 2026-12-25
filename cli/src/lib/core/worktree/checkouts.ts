import { CliError, ErrCode } from "../errors.ts";
import { runGit } from "./git.ts";

export interface Checkout {
  path: string;
  head: string;
  isOnBranch: boolean;
  isGone: boolean;
}

export function listCheckouts(repoRoot: string, branch: string): Checkout[] {
  const r = runGit(["worktree", "list", "--porcelain"], repoRoot);
  if (r.status !== 0) throw new CliError(ErrCode.IO, `git worktree list failed: ${r.stderr.trim()}`);
  return r.stdout
    .split("\n\n")
    .map((block) => block.split("\n"))
    .map((lines) => ({
      path: lines[0]!.replace(/^worktree /, ""),
      head: lines.find((line) => line.startsWith("HEAD "))?.slice("HEAD ".length) ?? "",
      isOnBranch: lines.includes(`branch refs/heads/${branch}`),
      isGone: lines.some((line) => line.startsWith("prunable")),
    }));
}
