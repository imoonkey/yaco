/** A red gate is a status and no CLI error: the result goes to stdout as `{ ok, data }`, and the
 * exit code is 0 or 1. So this ends the process itself. -> See: `doc/main/cli/gate.md` */

import { ok, type Result } from "../lib/core/result.ts";
import { CliError, ErrCode } from "../lib/core/errors.ts";
import { emit } from "../lib/core/json.ts";
import { runGate, type GateResult } from "../lib/core/gate/index.ts";

const HELP = `yaco gate — run the repo's exit gate against the session's diff

Usage:
  yaco gate [--base <ref>] [--json]
  yaco gate --help

Flags:
  --base <ref>   Diff baseline (default: merge-base of HEAD and main)
  --json         Emit {ok, data:{base, sha, checks, dirty}} on stdout (always —
                 a red gate is a status, not an error envelope; exit code is 1
                 when any check failed, 0 otherwise)

Reports the floor checks owed by the diff (verify / doc / review / qa) plus
whether the worktree is dirty. Checks are computed from the diff, not declared.
`;

function renderText(result: GateResult): string {
  const { base, sha, checks, dirty } = result.data;
  const lines: string[] = [`yaco gate (base=${base} head=${sha.slice(0, 7)})`];
  for (const [name, status] of Object.entries(checks)) {
    const tag = status === "pass" ? "PASS " : status === "fail" ? "FAIL " : "SKIP ";
    lines.push(`  ${tag} ${name}`);
  }
  if (dirty) lines.push("  DIRTY  worktree has uncommitted changes");
  lines.push(`  => ${result.ok ? "ok" : "BLOCKED"}`);
  return lines.join("\n") + "\n";
}

export async function handleGate(
  argv: string[],
  outer: { json: boolean },
): Promise<Result<unknown>> {
  let json = outer.json;
  let base: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return ok({ help: HELP });
    if (a === "--json") { json = true; continue; }
    if (a === "--base" || a.startsWith("--base=")) {
      let v: string | undefined;
      if (a.startsWith("--base=")) {
        v = a.slice("--base=".length);
      } else {
        const next = argv[i + 1];
        // A value that starts with `-` is a flag, as in `parseArgs`.
        if (next !== undefined && !next.startsWith("-")) { v = next; i++; }
      }
      if (!v) throw new CliError(ErrCode.USAGE, "--base requires a value");
      base = v;
      continue;
    }
    throw new CliError(ErrCode.USAGE, `unknown gate flag: ${a}`);
  }

  // Throws only when it could not run; a red gate has `ok: false`.
  const result = runGate(process.cwd(), base !== undefined ? { base } : {});

  if (json) {
    emit({ ok: result.ok, data: result.data });
    process.exit(result.ok ? 0 : 1);
  }
  process.stdout.write(renderText(result));
  process.exit(result.ok ? 0 : 1);
}
