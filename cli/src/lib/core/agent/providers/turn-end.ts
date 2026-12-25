import { isHiddenRecord } from "../agent-message.ts";
import { claudeUserInterrupt, isLocalRecord } from "./output.ts";

export type TurnEnd =
  | { kind: "failed"; text: string; isRateLimit: boolean }
  | { kind: "interrupted" }
  | { kind: "silent" };

interface Entry {
  type?: unknown;
  isSidechain?: unknown;
  isMeta?: unknown;
  origin?: { kind?: unknown } | null;
  isApiErrorMessage?: unknown;
  error?: unknown;
  message?: { content?: unknown };
  payload?: { type?: unknown; reason?: unknown; last_agent_message?: unknown; error?: { message?: unknown; codex_error_info?: unknown } | null };
}

function parse(line: string): Entry | null {
  try {
    return JSON.parse(line) as Entry | null;
  } catch {
    return null;
  }
}

const failed = (text: unknown, isRateLimit: boolean): TurnEnd =>
  ({ kind: "failed", text: (typeof text === "string" && text.trim()) || "no reason given", isRateLimit });

/** Claude logs an API error only after its last retry. */
function claudeTurnEnd({ type, isApiErrorMessage, error, message }: Entry): TurnEnd | null {
  if (type === "user" && claudeUserInterrupt(message?.content)) return { kind: "interrupted" };
  if (type !== "assistant" || isApiErrorMessage !== true) return null;
  const blocks = Array.isArray(message?.content) ? message.content as { text?: unknown }[] : [];
  return failed(blocks.map((block) => block?.text).filter((part) => typeof part === "string").join("\n"), error === "rate_limit");
}

function codexTurnEnd(payload: Entry["payload"]): TurnEnd | null {
  if (payload?.type === "turn_aborted" && payload.reason === "interrupted") return { kind: "interrupted" };
  if (payload?.type !== "task_complete") return null;
  if (!payload.error) return payload.last_agent_message === null ? { kind: "silent" } : null; // A plan, or a `/compact`.
  return failed(payload.error.message, payload.error.codex_error_info === "usage_limit_exceeded");
}

/** A turn that ended without an answer. */
export function turnEndOf(line: string): TurnEnd | null {
  if (!/"isApiErrorMessage":true|\[Request interrupted by user|"(task_complete|turn_aborted)"/.test(line)) return null;
  const entry = parse(line);
  if (!entry || entry.isSidechain === true) return null;
  return entry.type === "event_msg" ? codexTurnEnd(entry.payload) : claudeTurnEnd(entry);
}

/** A record of the main conversation after such an end: the session went on. */
export function isTurnRecord(line: string): boolean {
  if (!/"type":"(user|assistant|task_started)"/.test(line)) return false;
  const entry = parse(line);
  if (!entry) return false;
  if (entry.type === "event_msg") return entry.payload?.type === "task_started";
  return (entry.type === "user" || entry.type === "assistant") && entry.isSidechain !== true && !isHiddenRecord(entry) && !isLocalRecord(entry);
}
