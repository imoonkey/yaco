import { ok, type Result } from "../../lib/core/result.ts";
import { projectsRegistryPath } from "../../lib/core/paths/index.ts";
import { removeProject } from "../../lib/core/project/registry.ts";

export function runRemove(name: string, opts: { json: boolean }): Result<unknown> {
  const project = removeProject(name);
  if (opts.json) return ok({ removed: true, project, projectsFile: projectsRegistryPath() });
  return ok({ text: `removed project ${project.name}` });
}
