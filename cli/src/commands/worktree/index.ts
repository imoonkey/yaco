/** `yaco worktree <subcommand>` — area dispatcher.
 *
 *  Subcommands:
 *    create  <slug> [--base <branch>]
 *    merge   <slug> [--mode pr|local] [--base <branch>]
 *    cleanup <slug> [--base <branch> | --force]
 *    cleanup --merged [--base <branch>] [--yes]
 *
 *  All subcommands accept `--json`. Slug = lowercase alphanumeric + hyphens
 *  (no leading/trailing hyphen). Branch is always `task/<slug>`; worktree
 *  always lands at `<repoRoot>/.yaco/worktrees/<slug>` where `<repoRoot>` is
 *  resolved per-invocation from cwd via `git rev-parse --git-common-dir`.
 */

import { unknownSubcommand } from "../unknown-subcommand.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { createWorktree } from "../../lib/core/worktree/create.ts";
import { mergeWorktree } from "../../lib/core/worktree/merge.ts";
import { runCleanup, runCleanupMerged } from "./cleanup.ts";

const HELP = `yaco worktree — create, merge, and clean up git worktrees per task slug

Usage:
  yaco worktree create  <slug> [--base <branch>]                 [--json]
  yaco worktree merge   <slug> [--mode pr|local] [--base <branch>] [--json]
  yaco worktree cleanup <slug> [--base <branch> | --force]         [--json]
  yaco worktree cleanup --merged [--base <branch>] [--yes]        [--json]

Flags:
  --base <branch>     Base branch (default: main). cleanup <slug>: the branch that has
                      its commits (default: its upstream, else HEAD of the
                      primary checkout)
  --mode <pr|local>   Merge strategy (default: pr)
  --force             cleanup: delete also a dirty worktree, an unmerged branch,
                      ignored .env files, and the folder of a session
  --merged            cleanup: show delete or keep for each worktree, with the
                      reason. Merged = the base has all commits of the branch
  --yes               cleanup --merged: delete them (default: preview only)
  --json              Emit the {ok,data}/{ok,error} envelope
`;

interface ParsedSub {
  positional: string[];
  flags: {
    json: boolean;
    base?: string;
    mode?: string;
    force?: boolean;
    merged?: boolean;
    yes?: boolean;
    help?: boolean;
  };
}

function parseSub(argv: string[]): ParsedSub {
  const out: ParsedSub = { positional: [], flags: { json: false } };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      out.flags.help = true;
      continue;
    }
    if (arg === "--json") {
      out.flags.json = true;
      continue;
    }
    if (arg === "--force") {
      out.flags.force = true;
      continue;
    }
    if (arg === "--merged") {
      out.flags.merged = true;
      continue;
    }
    if (arg === "--yes") {
      out.flags.yes = true;
      continue;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 0) {
      assignFlag(out, arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith("--") && next !== "--")) {
        assignFlag(out, key, true);
      } else {
        assignFlag(out, key, next);
        i++;
      }
      continue;
    }
    out.positional.push(arg);
  }
  return out;
}

function assignFlag(out: ParsedSub, key: string, val: string | boolean): void {
  switch (key) {
    case "json":
      out.flags.json = val === true || val === "true";
      return;
    case "force":
      out.flags.force = val === true || val === "true";
      return;
    case "base":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--base requires a value");
      }
      out.flags.base = val;
      return;
    case "mode":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--mode requires a value");
      }
      out.flags.mode = val;
      return;
    default:
      throw new CliError(ErrCode.USAGE, `unknown flag: --${key}`);
  }
}

/** Per-subcommand allowed-flag set. --json and --help are always allowed.
 *  Anything outside the set fails USAGE so callers don't silently lose
 *  intent (`create --force`, `cleanup --base dev`, etc.). */
const ALLOWED_FLAGS: Record<string, ReadonlyArray<string>> = {
  create: ["base"],
  merge: ["base", "mode"],
  cleanup: ["force", "merged", "base", "yes"],
};

function rejectExtraFlags(parsed: ParsedSub, sub: string): void {
  const allowed = ALLOWED_FLAGS[sub];
  if (!allowed) return;
  const ok = new Set<string>([...allowed, "json", "help"]);
  for (const [key, val] of Object.entries(parsed.flags)) {
    // json defaults to false; help / mode / base / force start undefined.
    // Skip both so we only reject flags the caller actually passed.
    if (val === undefined || val === false) continue;
    if (!ok.has(key)) {
      throw new CliError(
        ErrCode.USAGE,
        `unknown flag for 'worktree ${sub}': --${key}`,
      );
    }
  }
}

export function handleWorktree(
  argv: string[],
  opts: { json: boolean },
): Result<unknown> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }

  const sub = argv[0]!;
  const rest = argv.slice(1);
  const parsed = parseSub(rest);
  if (parsed.flags.help) return ok({ help: HELP });
  const json = opts.json || parsed.flags.json;

  if (!(sub in ALLOWED_FLAGS)) {
    throw unknownSubcommand("worktree", sub, HELP, " `git worktree list` shows the worktrees.");
  }

  rejectExtraFlags(parsed, sub);

  if (sub === "cleanup") {
    const { merged, base, yes, force } = parsed.flags;
    if (merged) {
      if (force) throw new CliError(ErrCode.USAGE, "--merged does not accept --force");
      if (parsed.positional.length > 0) {
        throw new CliError(ErrCode.USAGE, `--merged does not accept a slug (got '${parsed.positional[0]}')`);
      }
      return runCleanupMerged({ json, base, yes });
    }
    if (yes) throw new CliError(ErrCode.USAGE, "--yes needs --merged for 'worktree cleanup'");
    if (base !== undefined && force) {
      throw new CliError(ErrCode.USAGE, "--base and --force are mutually exclusive: --force deletes also an unmerged branch");
    }
  }

  const slug = parsed.positional[0];
  if (!slug) {
    throw new CliError(ErrCode.USAGE, `yaco worktree ${sub} <slug>`);
  }
  if (parsed.positional.length > 1) {
    throw new CliError(
      ErrCode.USAGE,
      `yaco worktree ${sub}: unexpected argument '${parsed.positional[1]}'`,
    );
  }

  switch (sub) {
    case "create": {
      const result = createWorktree(slug, { base: parsed.flags.base });
      return dual(json, result, () =>
        `${result.reused ? "reused" : "created"} worktree '${result.slug}' at ${result.path} (${result.branch})\n`,
      );
    }
    case "merge": {
      const mode = parsed.flags.mode;
      if (mode !== undefined && mode !== "pr" && mode !== "local") {
        throw new CliError(
          ErrCode.USAGE,
          `--mode must be 'pr' or 'local' (got '${mode}')`,
        );
      }
      const result = mergeWorktree(slug, { mode, base: parsed.flags.base });
      return dual(json, result, () =>
        result.mode === "pr"
          ? `opened PR for '${result.slug}': ${result.url}\n`
          : `merged ${result.branch} into ${result.base}\n`,
      );
    }
    default: // cleanup: ALLOWED_FLAGS has no other name.
      return runCleanup(slug, { json, force: parsed.flags.force, base: parsed.flags.base });
  }
}
