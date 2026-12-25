import { readRegistry } from "../../lib/core/project/registry.ts";
import { type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import {
  projectsRegistryPath,
  type Project,
} from "../../lib/core/paths/index.ts";

export function runList(opts: { json: boolean }): Result<unknown> {
  const projects = readRegistry();
  const projectsFile = projectsRegistryPath();
  return dual(opts.json, { projects, projectsFile }, () => renderText(projects, projectsFile));
}

function renderText(projects: Project[], projectsFile: string): string {
  const lines: string[] = [`projects (${projectsFile}):`];
  if (projects.length === 0) {
    lines.push("  (none)");
  } else {
    const width = Math.max(...projects.map((p) => p.name.length));
    for (const p of projects) lines.push(`  ${p.name.padEnd(width)}  ${p.path}`);
  }
  return lines.join("\n") + "\n";
}
