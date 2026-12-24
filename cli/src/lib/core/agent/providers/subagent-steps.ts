/** The last step of subagents that work: the call or the text at the end of their logs. */

import type { SessionState } from "../model.ts";
import { openLog, scanBackward } from "./chat-log.ts";
import { resolveSubagentLog, type SubagentLog } from "./subagent-log.ts";
import type { ChatContent } from "./transcript-items.ts";

interface Step {
  text: string | null;
  /** Of the last whole record that was looked at. */
  end: number;
}

interface Read {
  /** Of the log. */
  size: number;
  step: Promise<Step>;
}

/** By path. All readers share one read of a log that did not grow. */
const reads = new Map<string, Read>();
const MAX_READS = 200;

/** A row has one line. */
const MAX_CHARS = 200;

function stepOf(contents: ChatContent[]): string | null {
  for (const content of contents.toReversed()) {
    if (content.kind === "tool") return `${content.name} ${content.summary}`.trim();
    if (content.kind === "subagent") return content.name;
    if (content.kind === "assistant") return content.text.slice(0, MAX_CHARS).split("\n")[0]!;
  }
  return null;
}

async function readStep({ path, parseLine }: SubagentLog): Promise<string | null> {
  const file = await openLog(path);
  if (!file) return null;
  const { size } = await file.stat().catch(async (e) => { await file.close(); throw e; });
  const last = reads.get(path);
  if (last?.size === size) {
    await file.close();
    return (await last.step).text;
  }
  const scan = async (): Promise<Step> => {
    const seen = await last?.step.catch(() => undefined);
    let text: string | null = null;
    const { end } = await scanBackward(file, size, (record, offset) => {
      if (seen && offset < seen.end) {
        text = seen.text;
        return true;
      }
      const { contents, isCopied } = parseLine(record.toString("utf-8"));
      text = stepOf(contents);
      return text !== null || isCopied === true;
    }, { oneAtLeast: false });
    return { text, end };
  };
  const step = scan().finally(() => file.close());
  reads.delete(path);
  reads.set(path, { size, step });
  // A read that failed is no answer for the next reader.
  step.catch(() => reads.delete(path));
  if (reads.size > MAX_READS) reads.delete(reads.keys().next().value!);
  return (await step).text;
}

/** By the id that was asked for. One that is not known, has no log that can be read now, or
 *  did nothing is absent: a step is only shown, and the next look reads it again. */
export async function readSubagentSteps(session: SessionState, ids: string[]): Promise<Record<string, string>> {
  const readOne = async (id: string): Promise<string | null> => {
    const log = await resolveSubagentLog(session, id);
    return log && readStep(log);
  };
  const steps = await Promise.all(ids.map(async (id) => [id, await readOne(id).catch(() => null)] as const));
  return Object.fromEntries(steps.filter((entry): entry is [string, string] => entry[1] !== null));
}
