/** The context that a session has left, as its TUI and the chat show it. One bounded read of
 *  the end of its log. -> See: `doc/main/cli/providers.md#session-state`. */

import type { SessionState } from "../model.ts";
import { CHAT_PROVIDERS, openLog, scanBackward } from "./chat-log.ts";
import type { SessionContext } from "./session-context.ts";

/** In percent. Undefined when the log does not say it: before the first answer, after a
 *  compact until the next one, or without a window. */
export async function readContextLeft(session: SessionState): Promise<number | undefined> {
  const provider = CHAT_PROVIDERS.get(session.provider);
  if (!provider) return undefined;
  try {
    const file = await openLog(await provider.resolveLogPath(session));
    if (!file) return undefined;
    try {
      let context: SessionContext = {};
      await scanBackward(file, (await file.stat()).size, (record) => {
        context = provider.parseLine(record.toString("utf-8")).context;
        return context.tokens !== undefined;
      }, { oneAtLeast: false });
      const { tokens } = await provider.resolveContext?.(context) ?? context;
      return tokens?.left ?? undefined;
    } finally {
      await file.close();
    }
  } catch {
    return undefined; // It is only shown: the status of a session does not depend on its log.
  }
}
