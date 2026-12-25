import { readFileSync } from "node:fs";
import { join } from "node:path";
import { userHome } from "./provider-home.ts";

/** Codex adds a line when it runs a `/rename`. One that it holds until its startup ends has
 * none, and an older line can be of an earlier session with the same name. */
export function hasCodexName(name: string, since: string): boolean {
  let index: string;
  try {
    index = readFileSync(join(userHome(), ".codex", "session_index.jsonl"), "utf-8");
  } catch {
    return false;
  }
  const mark = JSON.stringify(name);
  return index.split("\n").some((line) => line.includes(mark) && isNameSince(line, name, Date.parse(since)));
}

function isNameSince(line: string, name: string, since: number): boolean {
  try {
    const { thread_name, updated_at } = JSON.parse(line) as { thread_name?: unknown; updated_at?: unknown };
    return thread_name === name && Date.parse(String(updated_at)) >= since;
  } catch {
    return false; // Half a line: Codex writes it now.
  }
}
