/** `yaco project reorder <name>...` — put the registered projects in this order. */

import { ok, type Result } from "../../lib/core/result.ts";
import { reorderProjects } from "../../lib/core/project/registry.ts";

export function runReorder(names: string[], opts: { json: boolean }): Result<unknown> {
  const projects = reorderProjects(names);
  if (opts.json) return ok({ projects });
  return ok({ text: `project order: ${names.join(", ")}` });
}
