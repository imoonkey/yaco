import { basename } from "node:path";
import { readBackground, type BackgroundCount } from "../background.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, openLog, readBytes, scanBackward } from "./chat-log.ts";
import { getProvider } from "./index.ts";
import { isLocalRecord, readLines } from "./output.ts";
import { COMPACTED, type ChatContent } from "./transcript-items.ts";

export interface LastTurn {
  answer: string | null;
  answeredAt?: number;
  background: BackgroundCount | null;
}

/** Claude logs the end of a background task as text of the user. A task that was stopped
 *  most often starts no turn. */
const STOPPED_TASK = /<task-notification>.*<status>(stopped|killed)<\/status>/;

function isTurnMark(line: string, contents: ChatContent[]): boolean {
  const isMark = contents.some((content) => content.kind === "user" || content.kind === "agent" || content.kind === "interrupted"
    || (content.kind === "notice" && content !== COMPACTED));
  return isMark && !STOPPED_TASK.test(line) && !isLocalRecord(JSON.parse(line));
}

export async function readLastTurn(session: SessionState): Promise<LastTurn> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  const output = getProvider(session.provider).output;
  const path = await provider?.resolveLogPath(session) ?? null;
  const file = await openLog(path);
  if (!provider || !output || !path || !file) return { answer: null, background: null };
  try {
    const { size } = await file.stat();
    let answer: string | null = null;
    let answeredAt: number | undefined;
    await scanBackward(file, size, (record) => {
      const line = record.toString("utf-8");
      const { contents, ts } = provider.parseLine(line);
      if (contents.length === 0) return false;
      const event = output.classifyLine(line);
      if (event?.kind === "final") {
        answer = event.text;
        if (ts !== null) answeredAt = Date.parse(ts);
        return true;
      }
      return isTurnMark(line, contents);
    });
    const background = await readBackground(session, basename(path, ".jsonl"), size, (from) => readBytes(file, from, size));
    return { answer, answeredAt, background };
  } finally {
    await file.close();
  }
}

/** Codex can ask and work on, so a question can be open after its turn, before any amount of log. True
 * without a log: nobody knows. */
export async function hasOpenQuestion(session: SessionState): Promise<boolean> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  const file = await openLog(await provider?.resolveLogPath(session) ?? null);
  if (!provider || !file) return true;
  try {
    const answered = new Set<string>();
    let isOpen = false;
    await scanBackward(file, (await file.stat()).size, (record) => provider.parseLine(record.toString("utf-8")).contents.toReversed().some((content) => {
      if (content.kind === "info") for (const id of content.answers ?? []) answered.add(id);
      if (content.kind !== "assistant" || !content.questions) return content.kind === "user" || content.kind === "interrupted";
      isOpen = !answered.has(content.callId!);
      return true;
    }), { budget: Infinity });
    return isOpen;
  } finally {
    await file.close();
  }
}

async function hasRecord(session: SessionState, path: string, from: number, to: number, is: (line: string, contents: ChatContent[]) => boolean): Promise<boolean> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  if (!provider || from >= to) return false;
  for await (const line of readLines(path, from, to)) {
    if (is(line, provider.parseLine(line).contents)) return true;
  }
  return false;
}

export const wentOn = (session: SessionState, path: string, from: number, to: number): Promise<boolean> =>
  hasRecord(session, path, from, to, (line, contents) => isTurnMark(line, contents) || contents.some(({ kind }) => kind === "tool_result"));

export const hasPrompt = (session: SessionState, path: string, from: number): Promise<boolean> =>
  hasRecord(session, path, from, Infinity, (_line, contents) => contents.some(({ kind }) => kind === "user" || kind === "agent"));
