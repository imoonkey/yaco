/** Apart from `origin.ts`, so that no exported module contains the writer. -> See:
 * `doc/main/cli/exports.md` */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { originsDir } from "../paths/yaco-home.ts";
import { isResolvedSessionId, type SpawnedBy } from "./model.ts";

export interface OriginRecord {
  sessionId: string;
  spawnedBy: SpawnedBy;
  parentSession: string | null;
  firstHandle: string;
  createdAt: string;
}

const READ_CONCURRENCY = 8;

export function isSpawnedBy(value: unknown): value is SpawnedBy {
  return value === "user:web" || value === "user:terminal" || value === "agent";
}

export function originPathForSessionId(sessionId: string): string | null {
  if (!isResolvedSessionId(sessionId)) return null;
  let encoded: string;
  try {
    encoded = encodeURIComponent(sessionId);
  } catch {
    return null;
  }
  if (!encoded || encoded.includes("/") || encoded.includes("\\")) return null;
  return join(originsDir(), `${encoded}.json`);
}

/** Null for a missing or corrupt record too: that is no error. */
function parseOrigin(sessionId: string, raw: string): OriginRecord | null {
  try {
    const data = JSON.parse(raw) as Partial<OriginRecord>;
    if (data.sessionId !== sessionId || !isSpawnedBy(data.spawnedBy)) return null;
    return {
      sessionId,
      spawnedBy: data.spawnedBy,
      parentSession: typeof data.parentSession === "string" ? data.parentSession : null,
      firstHandle: typeof data.firstHandle === "string" ? data.firstHandle : "",
      createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
    };
  } catch {
    return null;
  }
}

/** An id without a record is absent. */
export async function readOrigins(
  sessionIds: readonly string[],
): Promise<Map<string, OriginRecord>> {
  const found = new Map<string, OriginRecord>();
  for (let i = 0; i < sessionIds.length; i += READ_CONCURRENCY) {
    const chunk = sessionIds.slice(i, i + READ_CONCURRENCY);
    const records = await Promise.all(chunk.map(async (sessionId) => {
      const path = originPathForSessionId(sessionId);
      if (!path) return null;
      try {
        return parseOrigin(sessionId, await readFile(path, "utf-8"));
      } catch {
        return null;
      }
    }));
    for (const record of records) if (record) found.set(record.sessionId, record);
  }
  return found;
}
