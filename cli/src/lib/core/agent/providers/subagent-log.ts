/** The id comes from a page, so nothing is read that the provider does not name as a subagent of
 * the session. -> See: `doc/main/cli/providers.md#subagents` */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SessionState } from "../model.ts";
import { readLines, resolveClaudeLogPath, resolveCodexLogPath } from "./output.ts";
import { codexSubagentName, codexSubagentParser, parseClaudeSubagentLine, type LineParser } from "./transcript-items.ts";

export interface SubagentLog {
  path: string;
  parseLine: LineParser;
  name: string;
  role?: string;
  /** The call that started it: Claude only. */
  callId?: string;
}

/** Nothing that can leave the folder: the id is a part of a path. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

async function readMeta(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf-8"));
  } catch {
    return null; // It is being written, or it is gone.
  }
}

/** The folder of the session also has the subagents of its subagents. */
async function claudeSubagentLog(session: SessionState, id: string): Promise<SubagentLog | null> {
  const log = resolveClaudeLogPath(session);
  if (!log) return null;
  const folder = join(log.slice(0, -".jsonl".length), "subagents");
  const files = (await readdir(folder).catch(() => [])).filter((file) => /^agent-.*\.meta\.json$/.test(file));
  const own = `agent-${id}.meta.json`;
  for (const file of files.includes(own) ? [own] : files) {
    const meta = await readMeta(join(folder, file));
    if (!meta || (file !== own && meta.toolUseId !== id)) continue;
    return {
      path: join(folder, `${basename(file, ".meta.json")}.jsonl`),
      parseLine: parseClaudeSubagentLine,
      name: String(meta.description ?? "Subagent"),
      ...(typeof meta.agentType === "string" && { role: meta.agentType }),
      ...(typeof meta.toolUseId === "string" && { callId: meta.toolUseId }),
    };
  }
  return null;
}

/** The first record names the parent. */
async function codexSubagentLog({ sessionId }: SessionState, id: string): Promise<SubagentLog | null> {
  const path = await resolveCodexLogPath({ sessionId: id });
  if (!path?.endsWith(`-${id}.jsonl`)) return null;
  for await (const line of readLines(path)) {
    const { source, session_id: root, parent_thread_id: parent, subagent_history_start_ordinal: start } = JSON.parse(line).payload;
    const spawned = source?.subagent?.thread_spawn;
    if (!spawned || (root !== sessionId && parent !== sessionId)) return null;
    return {
      path, parseLine: codexSubagentParser(start ?? 0), name: codexSubagentName(spawned.agent_path),
      ...(typeof spawned.agent_role === "string" && { role: spawned.agent_role }),
    };
  }
  return null;
}

const RESOLVERS = new Map([["claude", claudeSubagentLog], ["codex", codexSubagentLog]]);

/** What was found stays true, and a poll asks for it again and again. */
const found = new Map<string, SubagentLog>();
const MAX_FOUND = 500;

/** Null also when it has no log yet. For Claude `id` can be that of the call, because a call that
 * runs tells no other. */
export async function resolveSubagentLog(session: SessionState, id: string): Promise<SubagentLog | null> {
  if (!ID.test(id)) return null;
  const key = JSON.stringify([session.provider, session.sessionPath, session.sessionId, id]);
  const held = found.get(key);
  if (held) return held;
  const log = await RESOLVERS.get(session.provider)?.(session, id) ?? null;
  if (log) {
    if (found.size >= MAX_FOUND) found.delete(found.keys().next().value!);
    found.set(key, log);
  }
  return log;
}
