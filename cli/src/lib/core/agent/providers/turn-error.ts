import { isLocalRecord } from "./output.ts";

export interface TurnError {
  text: string;
  isRateLimit: boolean;
}

/** The API error that ended a turn, which Claude logs only after its last retry. */
export function turnErrorOf(line: string): TurnError | null {
  if (!line.includes('"isApiErrorMessage":true')) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const { type, isApiErrorMessage, isSidechain, error, message } = entry as {
    type?: unknown; isApiErrorMessage?: unknown; isSidechain?: unknown; error?: unknown; message?: { content?: unknown };
  };
  if (type !== "assistant" || isApiErrorMessage !== true || isSidechain === true) return null;
  const blocks = Array.isArray(message?.content) ? message.content as { text?: unknown }[] : [];
  const text = blocks.map((block) => block?.text).filter((part) => typeof part === "string").join("\n").trim();
  return { text: text || "API error", isRateLimit: error === "rate_limit" };
}

/** A record of the main conversation after the error: the session went on. */
export function isTurnRecord(line: string): boolean {
  if (!/"type":"(user|assistant)"/.test(line)) return false;
  try {
    const entry = JSON.parse(line);
    return (entry.type === "user" || entry.type === "assistant") && entry.isSidechain !== true && entry.isMeta !== true && !isLocalRecord(entry);
  } catch {
    return false;
  }
}
