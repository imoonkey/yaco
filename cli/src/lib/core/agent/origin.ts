import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** Reads all records, about 0.2 s for 10,000. */
export function sessionIdOfStart(createdAt: string): string | undefined {
  let files: string[];
  try {
    files = readdirSync(originsDir());
  } catch {
    return undefined;
  }
  for (const file of files) {
    const raw = readFileSync(join(originsDir(), file), "utf-8");
    if (raw.includes(`"createdAt":"${createdAt}"`)) return (JSON.parse(raw) as OriginRecord).sessionId;
  }
  return undefined;
}
