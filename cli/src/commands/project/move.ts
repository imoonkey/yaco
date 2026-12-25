import { existsSync, statSync } from "node:fs";

import { basename, dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import {
  applyPlan,
  countsFor,
  liveWriters,
  moveCountRows,
  planMove,
  renderProviderSections,
  type MovePlan,
} from "../../lib/core/project/move.ts";
import { physicalPath, type MatchMode } from "../../lib/core/project/match.ts";

export interface MoveHandlerOpts {
  json: boolean;
  prefix: boolean;
  dryRun: boolean;
  force: boolean;
}

export interface MoveReport {
  oldPath: string;
  newPath: string;
  mode: MatchMode;
  dryRun: boolean;
  rewrote: ReturnType<typeof countsFor>;
  plan: MovePlan;
}

export function runMove(
  oldArg: string,
  newArg: string,
  opts: MoveHandlerOpts,
): Result<unknown> {
  // The providers and the list of projects have the physical paths.
  const newPath = physicalPath(newArg);
  const target = physicalPath(oldArg);
  // A link that the user left at the old path, to the new one.
  const oldPath = target === newPath ? join(physicalPath(dirname(resolve(oldArg))), basename(resolve(oldArg))) : target;

  if (oldPath === newPath) {
    throw new CliError(
      ErrCode.USAGE,
      `<old-path> and <new-path> resolve to the same path: ${oldPath}`,
    );
  }

  if (!opts.force) {
    if (!existsSync(newPath)) {
      throw new CliError(
        ErrCode.IO,
        `<new-path> does not exist: ${newPath}. Move the files first (or pass --force).`,
      );
    }
    if (existsSync(oldPath) && isDirectory(oldPath)) {
      throw new CliError(
        ErrCode.IO,
        `<old-path> still exists as a directory: ${oldPath}. Finish the move first (or pass --force).`,
      );
    }
  }

  const mode: MatchMode = opts.prefix ? "prefix" : "exact";
  const plan = planMove({ oldPath, newPath, mode });

  const providerHits = plan.providers.reduce(
    (n, p) => n + Object.values(p.counts).reduce((a, b) => a + b, 0),
    0,
  );
  const totalHits = plan.sessions.length + plan.registry.length + providerHits;

  if (totalHits === 0) {
    throw new CliError(
      ErrCode.NOT_FOUND,
      `no metadata references ${oldPath} (mode=${mode})`,
    );
  }

  const live = opts.dryRun || opts.force ? [] : liveWriters(plan);
  if (live.length > 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `these sessions write to logs of this move, and it would cut them off. End them first: ${live.map((name) => `yaco agent kill ${name}`).join("; ")} (or pass --force)`,
    );
  }

  const rewrote = opts.dryRun ? countsFor(plan) : applyPlan(plan);
  const report: MoveReport = {
    oldPath, newPath, mode,
    dryRun: opts.dryRun,
    rewrote,
    plan,
  };

  if (opts.json) return ok(report);
  return ok({ text: renderText(report) });
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function renderText(report: MoveReport): string {
  const lines: string[] = [];
  const verb = report.dryRun ? "would rewrite" : "rewrote";
  lines.push(`yaco project move (${report.mode}${report.dryRun ? ", dry-run" : ""})`);
  lines.push(`  ${report.oldPath}`);
  lines.push(`    -> ${report.newPath}`);
  lines.push("");
  lines.push(`${verb}:`);
  for (const row of moveCountRows(report.rewrote)) {
    lines.push(`  ${row.label.padEnd(20)}${row.count}`);
  }
  lines.push("");
  if (report.plan.sessions.length > 0) {
    lines.push("yaco sessions:");
    for (const s of report.plan.sessions) {
      lines.push(`  ${s.handle}  ${s.oldSessionPath} -> ${s.newSessionPath}`);
    }
    lines.push("");
  }
  if (report.plan.registry.length > 0) {
    lines.push("yaco registry:");
    for (const r of report.plan.registry) {
      lines.push(`  ${r.id}  ${r.oldPath} -> ${r.newPath}`);
    }
    lines.push("");
  }
  lines.push(...renderProviderSections(report.plan));
  if (report.dryRun) {
    lines.push("Re-run without --dry-run to apply.");
  } else {
    lines.push("Done.");
  }
  return lines.join("\n") + "\n";
}
