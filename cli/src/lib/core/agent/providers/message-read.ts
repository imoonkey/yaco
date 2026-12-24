import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import { claudeMessages, codexMessages } from "./messages.ts";
import { readLines } from "./output.ts";
import type { SessionState } from "../model.ts";
import type { MessageFull, MessageRole, ProviderMessages } from "./types.ts";

export type { MessageFull, MessageRole } from "./types.ts";

export { validateName } from "../model.ts";

export interface MessagesRange {
  from: number | null;
  to: number | null;
}

/** `range` counts against every message of the log, not against what `role` and `type` kept. */
export interface MessageFilter {
  role?: MessageRole;
  /** `tool_use` also matches `tool_use:Bash`. With commas it is a list. */
  type?: string;
  range?: MessagesRange;
}

/** Not `getProvider(id).messages`: that registry reaches tmux, which no exported module may. A
 * Map, because an object also has the keys `toString` and `constructor`. */
const MESSAGE_PROVIDERS = new Map<string, () => ProviderMessages>([
  ["claude", claudeMessages],
  ["codex", codexMessages],
]);

export function messagesForProvider(provider: string): ProviderMessages | null {
  return MESSAGE_PROVIDERS.get(provider)?.() ?? null;
}

function matchesType(types: string[], t: string): boolean {
  return t.split(",").some((one) => types.some((x) => x === one || x.startsWith(`${one}:`)));
}

function resolveRange(range: MessagesRange, n: number): { from: number; to: number } {
  const from = range.from === null ? 0 : range.from < 0 ? range.from + n : range.from;
  const to = range.to === null ? n - 1 : range.to < 0 ? range.to + n : range.to;
  return { from: Math.max(0, from), to: Math.min(n - 1, to) };
}

export async function readMessageRows(
  session: Pick<SessionState, "handle" | "provider" | "sessionId" | "sessionPath">,
  filter: MessageFilter = {},
): Promise<Result<MessageFull[]>> {
  try {
    const messages = messagesForProvider(session.provider);
    if (!messages) {
      throw new CliError(
        ErrCode.INVALID,
        `provider "${session.provider}" has no registered adapter`,
      );
    }

    const path = await messages.resolveLogPath(session);
    if (!path) throw new CliError(ErrCode.NOT_FOUND, `no message log yet for "${session.handle}"`);

    // Keep only the rows that pass: a log can have hundreds of megabytes.
    let total = 0;
    const kept: MessageFull[] = [];
    try {
      for await (const line of readLines(path)) {
        const msg = messages.parseLine(line);
        if (!msg) continue;
        const index = total++;
        if (filter.role && msg.role !== filter.role) continue;
        if (filter.type && !matchesType(msg.types, filter.type)) continue;
        kept.push({ index, role: msg.role, types: msg.types, chars: msg.text.length, ts: msg.ts, text: msg.text });
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new CliError(ErrCode.NOT_FOUND, `message log for "${session.handle}" not found`);
      }
      throw new CliError(ErrCode.IO, `failed to read message log for "${session.handle}"`);
    }

    if (!filter.range) return ok(kept);
    const window = resolveRange(filter.range, total);
    return ok(kept.filter((r) => r.index >= window.from && r.index <= window.to));
  } catch (e) {
    return toErr(e);
  }
}
