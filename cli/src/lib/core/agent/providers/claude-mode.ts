import type { SessionState } from "../model.ts";
import { openLog, scanBackward } from "./chat-log.ts";
import { resolveClaudeLogPath } from "./output.ts";

const MARK = '"type":"permission-mode"';

/** Claude logs it with each prompt and at its end, so also a change that no hook tells. Null when it is not
 * near the end of the log. */
export async function loggedPermissionMode(session: SessionState): Promise<string | null> {
  const file = await openLog(resolveClaudeLogPath(session));
  if (!file) return null;
  try {
    let mode: string | null = null;
    await scanBackward(file, (await file.stat()).size, (record) => {
      if (!record.includes(MARK)) return false;
      const { type, permissionMode } = JSON.parse(record.toString("utf-8"));
      if (type === "permission-mode" && typeof permissionMode === "string") mode = permissionMode;
      return mode !== null;
    });
    return mode;
  } finally {
    await file.close();
  }
}
