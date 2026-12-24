/** How the last turn of a session ended, read from the end of its log. */

import { basename } from "node:path";
import { readBackground, type BackgroundCount } from "../background.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, openLog, readBytes, scanBackward } from "./chat-log.ts";
import { getProvider } from "./index.ts";
import { isLocalRecord, readLines } from "./output.ts";
import { COMPACTED, type ChatContent } from "./transcript-items.ts";

export interface LastTurn {
  /** Null when the turn has no final answer: no prompt yet, an interrupt, an error. */
  answer: string | null;
  /** When the answer was logged, in ms. */
  answeredAt?: number;
  /** What still runs in the background. Null when it is not known. */
  background: BackgroundCount | null;
}

/** Claude logs the end of a background task as text of the user. A task that was stopped
 *  most often starts no turn. */
const STOPPED_TASK = /<task-notification>.*<status>(stopped|killed)<\/status>/;

/** The record starts a turn, or says that one ended without an answer: a prompt, the end of
 *  a background task, an error. */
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

async function hasRecord(session: SessionState, path: string, from: number, to: number, is: (line: string, contents: ChatContent[]) => boolean): Promise<boolean> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  if (!provider || from >= to) return false;
  for await (const line of readLines(path, from, to)) {
    if (is(line, provider.parseLine(line).contents)) return true;
  }
  return false;
}

/** The agent went on in the bytes `[from, to)` of its log: a turn started, or the result of
 *  a call, which can be the answer to its question. */
export const wentOn = (session: SessionState, path: string, from: number, to: number): Promise<boolean> =>
  hasRecord(session, path, from, to, (line, contents) => isTurnMark(line, contents) || contents.some(({ kind }) => kind === "tool_result"));

/** A message came to the log after `from`. */
export const hasPrompt = (session: SessionState, path: string, from: number): Promise<boolean> =>
  hasRecord(session, path, from, Infinity, (_line, contents) => contents.some(({ kind }) => kind === "user" || kind === "agent"));
