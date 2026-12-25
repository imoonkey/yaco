import { isErr, type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import {
  readSessionSummaries,
  type SessionSummary,
} from "../../lib/core/agent/providers/summary-read.ts";
import { listByPath } from "../../lib/core/agent/session-state.ts";

export type { SessionSummary };

export async function runSummaries(projectPath: string, json: boolean): Promise<Result<unknown>> {
  const result = await readSessionSummaries(listByPath(projectPath));
  if (isErr(result)) return result;

  const summaries = result.value;
  return dual(json, summaries, () => renderSummaries(summaries));
}

export function renderSummaries(summaries: SessionSummary[]): string {
  if (summaries.length === 0) return "(no live sessions)\n";
  const width = Math.max(...summaries.map((s) => s.handle.length));
  return summaries.map((s) => `${s.handle.padEnd(width)}  ${s.label}`).join("\n") + "\n";
}
