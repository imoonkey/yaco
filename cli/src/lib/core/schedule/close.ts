import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { yacoExecutable } from "../../../package-root.ts";
import { readAsks } from "../agent/asks.ts";
import type { SessionState } from "../agent/model.ts";
import { CLAUDE_IDENTITY } from "../agent/provider-catalog.ts";
import { hasOpenQuestion, readLastTurn } from "../agent/providers/last-turn.ts";
import { readStates, resolveRenamedHandle } from "../agent/session-state.ts";
import { isAttached } from "../agent/tmux.ts";
import { uiStateDir } from "../paths/index.ts";

const CLOSE_TIMEOUT_MS = 10_000;
const READ_STAYS_MS = 24 * 60 * 60_000;

async function readUiState(name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(uiStateDir(), name), "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

/** The server moves a pin and a read mark to the new name later, and not when it was down. */
const isNow = (stored: string, handle: string): boolean => resolveRenamedHandle(stored) === handle;

async function isPinned(handle: string): Promise<boolean> {
  const pinned = await readUiState("pinned-sessions.json") as Record<string, string[]>;
  return Object.values(pinned).some((handles) => handles.some((stored) => isNow(stored, handle)));
}

/** It can be open in Chat, which tmux does not know. The mark has the time of the message, not of
 * the read. */
async function isReadAndNew({ handle, statusEnteredAt = "" }: SessionState): Promise<boolean> {
  const { sessionReadAt = {} } = await readUiState("unread-watermarks.json") as { sessionReadAt?: Record<string, number> };
  const isRead = Object.keys(sessionReadAt).some((key) => isNow(key.slice(key.lastIndexOf("::") + 2), handle));
  return isRead && Date.now() - Date.parse(statusEnteredAt) < READ_STAYS_MS;
}

/** Null of Claude can hide work. Null of Codex is a session that no hook has told yet. */
async function hasBackgroundWork(session: SessionState): Promise<boolean> {
  const { background } = await readLastTurn(session);
  return background === null ? session.provider === CLAUDE_IDENTITY.id : Object.keys(background).length > 0;
}

/** One that cannot be read counts too. */
async function hasOpenAsk({ sessionId }: SessionState): Promise<boolean> {
  let damaged = 0;
  const asks = await readAsks(sessionId, () => { damaged++; });
  return asks.length + damaged > 0;
}

/** Open in a terminal, read by the user, pinned, with an open question, or with work below it. */
export async function isInUse(session: SessionState): Promise<boolean> {
  return isAttached(session.handle)
    || readStates().some(({ parentSession }) => parentSession === session.handle)
    || await isPinned(session.handle)
    || await isReadAndNew(session)
    || await hasOpenAsk(session)
    || await hasOpenQuestion(session)
    || await hasBackgroundWork(session);
}

export async function closeSession(handle: string): Promise<void> {
  await promisify(execFile)(yacoExecutable(), ["agent", "kill", handle, "--if-unused"], { timeout: CLOSE_TIMEOUT_MS });
}
