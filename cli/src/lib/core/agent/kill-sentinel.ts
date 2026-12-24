/** Tells the EXIT trap that a kill was intended, and no crash. The wrapper has the same check,
 * `kill_sentinel_matches`. -> See: `doc/main/cli/state-contract.md` */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { ensureStateDir, stateDir } from "./session-state.ts";

function sentinelPath(handle: string): string {
  return join(stateDir(), `.killing-${handle}`);
}

export function writeKillSentinel(handle: string, createdAt: string): void {
  ensureStateDir();
  writeFileSync(sentinelPath(handle), createdAt);
}

export function removeKillSentinel(handle: string): void {
  const path = sentinelPath(handle);
  if (!existsSync(path)) return;
  try {
    unlinkSync(path);
  } catch {
    /* best effort */
  }
}

/** Only for that `createdAt`: an old sentinel must not hide the crash of a later session with the
 * same handle. */
export function killSentinelMatches(handle: string, createdAt: string): boolean {
  const path = sentinelPath(handle);
  if (!existsSync(path)) return false;
  try {
    return readFileSync(path, "utf-8").trim() === createdAt;
  } catch {
    return false;
  }
}
