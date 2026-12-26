/** No hook tells that a turn was stopped: the log does, less than half a second after the Escape. */

import { existsSync, statSync } from "node:fs";
import type { InputTarget } from "./guarded-input.ts";
import { setStatus, stripAnsi, type SessionState } from "./model.ts";
import { CHAT_PROVIDERS } from "./providers/chat-log.ts";
import { showsBusy } from "./providers/idle.ts";
import { hasTypedInput } from "./providers/input-box.ts";
import { readLines } from "./providers/output.ts";
import { isTurnRecord, turnEndOf } from "./providers/turn-end.ts";
import { readState, updateState } from "./session-state.ts";
import { captureScreen } from "./tmux.ts";
import { sleepSync } from "../sleep.ts";

const LOG_MS = 1500;
const LOG_POLL_MS = 100;
/** A message that waited begins in the same moment as the end, and no hook tells that. */
const SECOND_LOOK_MS = 300;

export interface LogEnd { path: string; size: number }

/** Take it before the Escape: an end in the log before this place is of an older turn. */
export async function logEnd(state: SessionState): Promise<LogEnd | null> {
  const path = await CHAT_PROVIDERS.get(state.provider)?.resolveLogPath(state);
  return path && existsSync(path) ? { path, size: statSync(path).size } : null;
}

async function isStoppedSince({ path, size }: LogEnd): Promise<boolean> {
  let isStopped = false;
  for await (const line of readLines(path, size)) {
    if (turnEndOf(line)?.kind === "interrupted") isStopped = true;
    else if (isTurnRecord(line)) isStopped = false;
  }
  return isStopped;
}

/** False when the turn goes on or nothing proves its end: then the next reconcile tells. */
export async function followStop(target: InputTarget, log: LogEnd): Promise<boolean> {
  const deadline = Date.now() + LOG_MS;
  while (!await isStoppedSince(log)) {
    // A turn without output ends without a record, and its prompt is back in the box.
    if (Date.now() >= deadline || hasTypedInput(captureScreen(target.handle), target.provider)) return false;
    sleepSync(LOG_POLL_MS);
  }
  const seen = readState(target.handle);
  sleepSync(SECOND_LOOK_MS);
  if (!seen || showsBusy(stripAnsi(captureScreen(target.handle))) || !await isStoppedSince(log)) return false;
  return endStoppedTurn(target, ({ statusEnteredAt, turn }) => statusEnteredAt === seen.statusEnteredAt && turn?.id === seen.turn?.id);
}

export function endStoppedTurn(target: InputTarget, isSame: (state: SessionState) => boolean = () => true): boolean {
  if (readState(target.handle)?.status !== "processing") return false;
  return updateState(target, (current) => {
    if (current.status !== "processing" || !isSame(current)) return null;
    const next = { ...current };
    setStatus(next, "idle");
    next.idleReason = "interrupted";
    return next;
  }) !== null;
}
