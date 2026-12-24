/** How the last turn of a session ended, read from the end of its log. */

import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { readBackground, type BackgroundCount } from "../background.ts";
import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, openLog, readBytes, scanBackward } from "./chat-log.ts";
import { getProvider } from "./index.ts";
import type { ChatContent } from "./transcript-items.ts";

export interface LastTurn {
  /** Null when the turn has no final answer: no prompt yet, an interrupt, an error. */
  answer: string | null;
  /** What still runs in the background. Null when it is not known. */
  background: BackgroundCount | null;
}

/** Claude logs `/compact` or `/rename` as text of the user that starts so. The agent does
 *  not see it. A skill, which starts a turn, has `<command-message>` first. */
const LOCAL_COMMAND = '"<command-name>';

const isPrompt = (line: string, contents: ChatContent[]): boolean =>
  contents.some(({ kind }) => kind === "user" || kind === "agent") && !line.includes(LOCAL_COMMAND);

export async function readLastTurn(session: SessionState): Promise<LastTurn> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  const output = getProvider(session.provider).output;
  const path = await provider?.resolveLogPath(session) ?? null;
  const file = await openLog(path);
  if (!provider || !output || !path || !file) return { answer: null, background: null };
  try {
    const { size } = await file.stat();
    let answer: string | null = null;
    await scanBackward(file, size, (record) => {
      const line = record.toString("utf-8");
      const { contents } = provider.parseLine(line);
      if (contents.length === 0) return false;
      const event = output.classifyLine(line);
      if (event?.kind === "final") answer = event.text;
      return answer !== null || isPrompt(line, contents) || contents.some(({ kind }) => kind === "interrupted");
    });
    const background = await readBackground(session, basename(path, ".jsonl"), size, (from) => readBytes(file, from, size));
    return { answer, background };
  } finally {
    await file.close();
  }
}

/** The agent went on in the bytes `[from, to)` of its log: it got a prompt, or the result of
 *  a call, which can be the answer to its question. */
export async function wentOn(session: SessionState, path: string, from: number, to: number): Promise<boolean> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  if (!provider || from >= to) return false;
  const input = createReadStream(path, { start: from, end: to - 1 });
  try {
    for await (const line of createInterface({ input })) {
      const { contents } = provider.parseLine(line);
      if (isPrompt(line, contents) || contents.some(({ kind }) => kind === "tool_result")) return true;
    }
    return false;
  } finally {
    input.destroy();
  }
}
