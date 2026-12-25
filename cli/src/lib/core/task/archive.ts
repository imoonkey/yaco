import { CliError, ErrCode } from "../errors.ts";
import { childrenOf } from "./graph.ts";
import { TERMINAL, type TaskGraph } from "./model.ts";

export function collectDescendants(tasks: TaskGraph, tid: string): string[] {
  return childrenOf(tasks, tid).flatMap((child) => [child, ...collectDescendants(tasks, child)]);
}

export function archiveTask(tasks: TaskGraph, tid: string): string[] {
  const t = tasks[tid];
  if (!t) {
    throw new CliError(ErrCode.NOT_FOUND, `task '${tid}' not found`);
  }
  if (!TERMINAL.has(t.state)) {
    throw new CliError(
      ErrCode.CONFLICT,
      `task '${tid}' is not terminal (state=${t.state})`,
    );
  }
  const children = collectDescendants(tasks, tid);
  const nonTerminal = children.filter((c) => !TERMINAL.has(tasks[c]!.state));
  if (nonTerminal.length > 0) {
    throw new CliError(
      ErrCode.CONFLICT,
      `has non-terminal children: ${nonTerminal.join(", ")}`,
    );
  }
  const toArchive = [tid, ...children];
  for (const id of toArchive) {
    tasks[id]!.workset = "archive";
  }
  return toArchive;
}
