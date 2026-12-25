import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { CliError } from "../../lib/core/errors.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { PLAN_DIR, projectsRegistryPath } from "../../lib/core/paths/index.ts";
import { oldLayoutHint } from "../../lib/core/task/read.ts";
import { addProject } from "../../lib/core/project/registry.ts";
import { runGit } from "../../lib/core/worktree/git.ts";
import { runPlanInit, type PlanInitResult } from "../plan/init.ts";

export async function runAdd(
  name: string,
  path: string,
  opts: { json: boolean },
): Promise<Result<unknown>> {
  const project = addProject({ name, path });
  const oldLayout = await oldLayoutHint(project.path);
  const { plan, hint } = oldLayout ? { plan: null, hint: oldLayout } : initPlan(project.path);
  if (opts.json) return ok({ project, projectsFile: projectsRegistryPath(), plan, ...(hint && { hint }) });
  const planLine = plan ? `\nplan repo: ${plan.planDir} (${plan.initialized ? "git init" : "already a repo"})` : "";
  return ok({ text: `added project ${project.name} -> ${project.path}${planLine}${hint ? `\n${hint}` : ""}` });
}

/** The project is registered by now, so a plan repo that cannot be made is no failure of the add. */
function initPlan(path: string): { plan: PlanInitResult | null; hint?: string } {
  if (!planNeedsInit(path)) return { plan: null };
  try {
    return { plan: runPlanInit({ cwd: path }) };
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { plan: null, hint: `no plan repo: ${error.message}` };
  }
}

function planNeedsInit(path: string): boolean {
  const top = runGit(["rev-parse", "--show-toplevel"], path);
  if (top.status !== 0 || resolve(top.stdout.trim()) !== resolve(path)) return false;
  if (existsSync(join(path, PLAN_DIR, ".git"))) return false;
  return runGit(["ls-files", "--error-unmatch", "--", PLAN_DIR], path).status !== 0;
}
