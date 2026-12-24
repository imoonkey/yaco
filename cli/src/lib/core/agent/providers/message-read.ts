/** The one message-inventory read, shared by `yaco agent messages` and
 *  `app/server`'s channel commands.
 *
 *  One read of the session's provider log. Every message in it gets a stable
 *  absolute index, and the optional filter narrows which rows come back without
 *  ever renumbering them. Both mechanisms — the CLI command and the in-process
 *  app call — run this function, so the filtering and index semantics cannot
 *  drift apart.
 *
 *  The session is an explicit input. Resolving a handle to a `SessionState` is
 *  the caller's job (the CLI reads its state file; the app reads its own), which
 *  is what keeps this module free of the ambient per-request state and of the
 *  mutation modules an exported closure may not reach. Failures come back as
 *  `Result`, never as a throw: at the moment the subprocess boundary disappears
 *  the app must not silently acquire unhandled exceptions.
 *
 *  -> See: `doc/main/cli/exports.md` (the six eligibility rules this obeys). */

import { CliError, ErrCode, toErr } from "../../errors.ts";
import { ok, type Result } from "../../result.ts";
import { claudeMessages, codexMessages } from "./messages.ts";
import { readLines } from "./output.ts";
import type { SessionState } from "../model.ts";
import type { MessageFull, MessageRole, ProviderMessages } from "./types.ts";

export type { MessageFull, MessageRole } from "./types.ts";

/** The handle alphabet `yaco agent messages` enforces, published because an
 *  in-process caller resolves the handle itself and must reject exactly what
 *  the command rejects — down to the USAGE error body. */
export { validateName } from "../model.ts";

/** Inclusive absolute-index window. Null bounds are open; negatives count from
 *  the end. */
export interface MessagesRange {
  from: number | null;
  to: number | null;
}

/** Which rows to return. Absent members do not narrow, and no member changes an
 *  index: `range` addresses absolute indices, and its open and end-relative
 *  bounds count against every message in the log, not against what `role` and
 *  `type` kept. */
export interface MessageFilter {
  role?: MessageRole;
  /** Matches a row whose `types` contains this token exactly or as the head of
   *  a `head:detail` token, so `tool_use` matches `tool_use:Bash`. With commas it is a
   *  list, and one match is enough. */
  type?: string;
  range?: MessagesRange;
}

/** Providers that can be read back as a message inventory — the single answer
 *  to "which reader does this provider use", for the CLI and the app alike.
 *
 *  Deliberately not `getProvider(id).messages`: the TUI registry reaches tmux
 *  and the session lifecycle, which no exported closure may. A provider added
 *  to that registry with a `messages` capability and not listed here would read
 *  as unregistered, so `test/agent-messages.test.ts` fails closed on exactly
 *  that divergence.
 *
 *  A Map keeps membership to listed ids only — a plain object would resolve
 *  inherited keys like "toString" or "constructor". */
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

/** An absolute-index window resolved against `n` rows: end-relative negatives
 *  counted from the end, then clamped to [0,n). An empty window keeps nothing. */
function resolveRange(range: MessagesRange, n: number): { from: number; to: number } {
  const from = range.from === null ? 0 : range.from < 0 ? range.from + n : range.from;
  const to = range.to === null ? n - 1 : range.to < 0 ? range.to + n : range.to;
  return { from: Math.max(0, from), to: Math.min(n - 1, to) };
}

/** Read the session's message log once and return the rows that pass `filter`,
 *  each carrying its absolute index in the full kept-row sequence.
 *
 *  Errors: `INVALID` when the provider has no message reader, `NOT_FOUND` when
 *  the session has no log yet or it has since disappeared, `IO` when the log
 *  cannot be read. */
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

    // Keep only rows that survive `role`/`type`: both are index-independent, so a `/last`
    // over a log of hundreds of megabytes retains a few rows. `total` still counts every
    // parsed row, which is what `range` and every index are measured against.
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
