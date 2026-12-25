import { readRegistry } from "../../lib/core/project/registry.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { findProjectForCwd } from "../../lib/core/project/find-cwd.ts";
import {
  projectsRegistryPath,
  type Project,
} from "../../lib/core/paths/index.ts";

export function runCurrent(opts: { json: boolean; cwd?: string }): Result<unknown> {
  const cwd = opts.cwd ?? process.cwd();
  const project = findProjectForCwd(cwd, readRegistry());
  if (!project) {
    throw new CliError(ErrCode.NOT_FOUND, `no registered project owns the current directory: ${cwd}`);
  }
  const projectsFile = projectsRegistryPath();
  return dual(opts.json, { project, projectsFile }, () => renderText(project));
}

function renderText(project: Project): string {
  return `${project.name}  ${project.path}\n`;
}
