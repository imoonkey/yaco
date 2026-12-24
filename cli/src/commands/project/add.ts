/** A new project also gets its private plan repo. One with an old layout gets the advice to move
 * its plan, and no empty one. */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { ok, type Result } from "../../lib/core/result.ts";
import { PLAN_DIR, projectsRegistryPath } from "../../lib/core/paths/index.ts";
import { oldLayoutHint } from "../../lib/core/task/read.ts";
import { addProject } from "../../lib/core/project/registry.ts";
import { runGit } from "../../lib/core/worktree/git.ts";
import { runPlanInit } from "../plan/init.ts";

export async function runAdd(
  name: string,
  path: string,
  opts: { json: boolean },
): Promise<Result<unknown>> {
  const project = addProject({ name, path });
  const hint = await oldLayoutHint(project.path);
  const plan = !hint && planNeedsInit(project.path) ? runPlanInit({ cwd: project.path }) : null;
  if (opts.json) return ok({ project, projectsFile: projectsRegistryPath(), plan, ...(hint && { hint }) });
  const planLine = plan ? `\nplan repo: ${plan.planDir} (${plan.initialized ? "git init" : "already a repo"})` : "";
  return ok({ text: `added project ${project.name} -> ${project.path}${planLine}${hint ? `\n${hint}` : ""}` });
}

/** Not when the plan is a repo already, or the host commits it. Not in a folder of a repo either:
 * the plan would be at the wrong level. */
function planNeedsInit(path: string): boolean {
  const top = runGit(["rev-parse", "--show-toplevel"], path);
  if (top.status !== 0 || resolve(top.stdout.trim()) !== resolve(path)) return false;
  if (existsSync(join(path, PLAN_DIR, ".git"))) return false;
  return runGit(["ls-files", "--error-unmatch", "--", PLAN_DIR], path).status !== 0;
}
