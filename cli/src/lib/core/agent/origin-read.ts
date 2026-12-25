/** Apart from `origin.ts`, so that no exported module contains the writer. -> See:
 * `doc/main/cli/exports.md` */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inBatches } from "../in-batches.ts";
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
  return value === "user:web" || value === "user:terminal" || value === "agent" || value === "schedule";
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

async function readOrigin(sessionId: string): Promise<OriginRecord | null> {
  const path = originPathForSessionId(sessionId);
  const raw = path && await readFile(path, "utf-8").catch(() => null);
  return raw ? parseOrigin(sessionId, raw) : null;
}

export async function readOrigins(sessionIds: readonly string[]): Promise<Map<string, OriginRecord>> {
  const records = await inBatches(sessionIds, READ_CONCURRENCY, readOrigin);
  return new Map(records.flatMap((record) => (record ? [[record.sessionId, record]] : [])));
}
