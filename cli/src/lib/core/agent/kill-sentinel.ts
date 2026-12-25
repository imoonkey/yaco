/** -> See: `doc/main/cli/state-contract.md` */
import { readFileSync, unlinkSync, writeFileSync } from "fs";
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
  try {
    unlinkSync(sentinelPath(handle));
  } catch {
    /* absent, or best effort */
  }
}

/** Only for that `createdAt`: an old sentinel must not hide the crash of a later session with the
 * same handle. */
export function killSentinelMatches(handle: string, createdAt: string): boolean {
  try {
    return readFileSync(sentinelPath(handle), "utf-8").trim() === createdAt;
  } catch {
    return false;
  }
}
