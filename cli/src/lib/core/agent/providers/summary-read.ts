/** -> See: `doc/main/cli/providers.md#session-summaries`, `doc/main/cli/exports.md` */

import { toErr } from "../../errors.ts";
import { inBatches } from "../../in-batches.ts";
import { ok, type Result } from "../../result.ts";
import { isResolvedSessionId } from "../model.ts";
import { claudeChatLog } from "./claude-chat-log.ts";
import { claudeLogLabel, firstLabelInLog } from "./log-label.ts";
import { resolveCodexLogPaths } from "./output.ts";
import { firstMeaningfulMessage } from "./prompt-label.ts";
import { codexThreadRow } from "./codex-thread.ts";

export interface SummaryTarget {
  handle: string;
  provider: string;
  pid: number;
  sessionId: string;
  sessionPath: string;
}

export interface SessionSummary {
  handle: string;
  sessionId: string;
  provider: string;
  label: string;
}

const READ_CONCURRENCY = 8;

type ProviderSummary = (target: SummaryTarget) => Promise<string | null>;

async function claudeLabel(target: SummaryTarget): Promise<string | null> {
  if (!target.sessionPath) return null;
  const path = claudeChatLog(target);
  return path ? claudeLogLabel(path, target.handle) : null;
}

function codexTexts(line: string): string[] {
  try {
    const entry = JSON.parse(line);
    if (entry.type !== "response_item" || entry.payload?.role !== "user") return [];
    const texts: string[] = [];
    for (const block of entry.payload.content ?? []) {
      if (
        block.type === "input_text" && block.text &&
        !block.text.startsWith("#") && !block.text.startsWith("<")
      ) {
        texts.push(block.text);
      }
    }
    return texts;
  } catch {
    return [];
  }
}

async function codexLabel(target: SummaryTarget): Promise<string | null> {
  const row = codexThreadRow(target.sessionId);
  const first = firstMeaningfulMessage([row?.first ?? ""], target.handle);
  if (first) return first;

  for await (const path of resolveCodexLogPaths(target)) {
    const rollout = await firstLabelInLog(path, codexTexts, target.handle);
    if (rollout) return rollout;
  }

  return firstMeaningfulMessage([row?.title ?? ""], target.handle);
}

/** Not `getProvider(id).history`, because no exported module may reach tmux. A Map, because an
 * object also has the keys `toString` and `constructor`. */
const SUMMARY_PROVIDERS = new Map<string, ProviderSummary>([
  ["claude", claudeLabel],
  ["codex", codexLabel],
]);

export function summarizerForProvider(provider: string): ProviderSummary | null {
  return SUMMARY_PROVIDERS.get(provider) ?? null;
}

export async function readSessionSummaries(
  targets: readonly SummaryTarget[],
): Promise<Result<SessionSummary[]>> {
  try {
    const readable = targets.filter(
      (t) => isResolvedSessionId(t.sessionId) && summarizerForProvider(t.provider),
    );
    const summaries = await inBatches(readable, READ_CONCURRENCY, async (target) => {
      const label = await summarizerForProvider(target.provider)!(target);
      const { handle, sessionId, provider } = target;
      return label === null ? [] : [{ handle, sessionId, provider, label }];
    });
    return ok(summaries.flat());
  } catch (e) {
    return toErr(e);
  }
}
