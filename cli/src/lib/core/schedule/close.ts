import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { yacoExecutable } from "../../../package-root.ts";
import type { SessionState } from "../agent/model.ts";
import { CLAUDE_IDENTITY } from "../agent/provider-catalog.ts";
import { readLastTurn } from "../agent/providers/last-turn.ts";
import { readStates } from "../agent/session-state.ts";
import { isAttached } from "../agent/tmux.ts";
import { uiStateDir } from "../paths/index.ts";

const CLOSE_TIMEOUT_MS = 10_000;

async function isPinned(handle: string): Promise<boolean> {
  try {
    const pinned = JSON.parse(await readFile(join(uiStateDir(), "pinned-sessions.json"), "utf-8")) as Record<string, string[]>;
    return Object.values(pinned).some((handles) => handles.includes(handle));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

/** Claude tells what it runs in the background, Codex does not. */
async function hasBackgroundWork(session: SessionState): Promise<boolean> {
  if (session.provider !== CLAUDE_IDENTITY.id) return false;
  const { background } = await readLastTurn(session);
  return background === null || Object.keys(background).length > 0;
}

/** Open in a terminal, pinned, or with work below it. */
export async function isInUse(session: SessionState): Promise<boolean> {
  return isAttached(session.handle)
    || readStates().some(({ parentSession }) => parentSession === session.handle)
    || await isPinned(session.handle)
    || await hasBackgroundWork(session);
}

export async function closeSession(handle: string): Promise<void> {
  await promisify(execFile)(yacoExecutable(), ["agent", "kill", handle], { timeout: CLOSE_TIMEOUT_MS });
}
