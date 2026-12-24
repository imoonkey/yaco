/** Tells how a session started, after its state is deleted. One file for each session: an
 * exclusive create lets the first writer win over all processes. The reader is `origin-read.ts`. */

import { mkdirSync, writeFileSync } from "node:fs";
import { isSpawnedBy, originPathForSessionId, type OriginRecord } from "./origin-read.ts";
import { originsDir } from "../paths/yaco-home.ts";
import { isResolvedSessionId, type SessionState } from "./model.ts";

export function recordOriginIfResolved(state: SessionState): void {
  if (state.resumedFrom) return;
  if (!isResolvedSessionId(state.sessionId)) return;
  if (!isSpawnedBy(state.spawnedBy)) return;

  const path = originPathForSessionId(state.sessionId);
  if (!path) return;

  const record: OriginRecord = {
    sessionId: state.sessionId,
    spawnedBy: state.spawnedBy,
    parentSession: state.parentSession ?? null,
    firstHandle: state.handle,
    createdAt: state.createdAt,
  };

  try {
    mkdirSync(originsDir(), { recursive: true });
    writeFileSync(path, JSON.stringify(record), { flag: "wx" });
  } catch {
    // The record is not necessary: no error of it may stop the agent.
  }
}
