/** `yaco agent history` — the argv-and-render adapter over the shared project-history
 *  read, for one project or for each registered one. `--grep` is in `history-grep.ts`.
 *
 *  Merging, windowing and live tagging are `core/agent`'s `readProjectHistory`,
 *  which `app/server` calls in process; this module resolves the flags, supplies
 *  the live sessions from YACO's own state files, and renders. One
 *  implementation behind both call mechanisms. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { isErr } from "../../lib/core/result.ts";
import { DEFAULT_HISTORY_LIMIT, readProjectHistory } from "../../lib/core/agent/providers/history.ts";
import { clampNotice } from "../../lib/core/agent/model.ts";
import { listByPath } from "../../lib/core/agent/session-state.ts";
import type { HistorySession, HistoryWindow } from "../../lib/core/agent/providers/types.ts";
import { resolve } from "node:path";
import { readProjects } from "../../lib/core/paths/index.ts";
import { grepSessions, type GrepMatch } from "./history-grep.ts";

export const HISTORY_USAGE =
  "yaco agent history [--path <project-path>|--all] [--since <when>] [--grep <text>] [--limit <n>] [--json]\n" +
  "Sessions of a project, live (*) and ended, the newest first: time of the last message (UTC), id, name, first prompt.\n" +
  "  --all           each registered project\n" +
  "  --since <when>  2026-06-15 (UTC), 2026-06-15T00:00:00Z, or an age: 7d, 12h\n" +
  "  --grep <text>   only sessions with this text in a message (in any case; not your own session)\n" +
  `  --limit <n>     at most n sessions (${DEFAULT_HISTORY_LIMIT})\n` +
  "Read one: yaco agent messages <id> --type text --full";

export interface HistoryArgs {
  /** Undefined: each registered project. */
  projectPath?: string;
  limit: number;
  since?: Date;
  grep?: string;
  json: boolean;
}

function usage(detail: string): CliError {
  return new CliError(ErrCode.USAGE, `${detail}\nUsage: ${HISTORY_USAGE}`);
}

function requireValue(label: string, value: string | undefined): string {
  if (value === undefined || value === "" || value.startsWith("-")) {
    throw usage(`${label} requires a value`);
  }
  return value;
}

function parseLimitValue(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw usage(`--limit requires a positive integer (got: ${value ?? "<missing>"})`);
  }
  const limit = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw usage(`--limit requires a positive integer (got: ${value})`);
  }
  return limit;
}

/** A date is a day in UTC; a time must name its zone. */
const TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const AGE = /^(\d{1,5})([dh])$/;
const HOUR_MS = 3_600_000;

function parseSinceValue(value: string | undefined): Date {
  const raw = requireValue("--since", value);
  const [, count, unit] = AGE.exec(raw) ?? [];
  const since = count
    ? new Date(Date.now() - Number(count) * HOUR_MS * (unit === "d" ? 24 : 1))
    : new Date(TIME.test(raw) ? raw : NaN);
  if (Number.isNaN(since.getTime())) {
    throw usage(`--since requires a date (2026-06-15), a time with its zone (2026-06-15T00:00:00Z) or an age (7d, 12h), got: ${raw}`);
  }
  return since;
}

/** Strict allowlist parser. Only documented flags are accepted; any unknown
 *  flag or leftover positional is USAGE so machine callers cannot silently scan
 *  the wrong history window. */
export function parseHistoryArgs(args: string[]): HistoryArgs {
  let path: string | undefined;
  let all = false;
  let grep: string | undefined;
  let limit = DEFAULT_HISTORY_LIMIT;
  let since: Date | undefined;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") { json = true; continue; }
    if (arg === "--all") { all = true; continue; }
    if (arg === "--path") { path = requireValue("--path", args[++i]); continue; }
    if (arg.startsWith("--path=")) { path = requireValue("--path", arg.slice("--path=".length)); continue; }
    if (arg === "--grep") { grep = requireValue("--grep", args[++i]); continue; }
    if (arg.startsWith("--grep=")) { grep = arg.slice("--grep=".length); continue; }
    if (arg === "--limit") { limit = parseLimitValue(args[++i]); continue; }
    if (arg.startsWith("--limit=")) { limit = parseLimitValue(arg.slice("--limit=".length)); continue; }
    if (arg === "--since") { since = parseSinceValue(args[++i]); continue; }
    if (arg.startsWith("--since=")) { since = parseSinceValue(arg.slice("--since=".length)); continue; }
    if (arg.startsWith("-")) throw usage(`unknown flag: ${arg}`);
    throw usage(`unexpected argument: ${arg}`);
  }

  if (all && path !== undefined) throw usage("--all and --path are mutually exclusive");
  if (grep?.trim() === "") throw usage("--grep requires a value");
  return { projectPath: all ? undefined : resolve(path ?? ""), limit, since, grep, json };
}

export type HistoryRow = HistorySession & { project?: string; match?: GrepMatch };
type HistoryResult = Omit<HistoryWindow, "rows"> & { rows: HistoryRow[];
  /** Sessions that `--grep` could not search; absent when it could search all. */
  unread?: number;
};

/** The rows of each registered project. A session of a project in another one belongs to
 *  the inner one, which has the longer path. */
async function readAllProjects(options: { limit?: number; since?: Date }): Promise<HistoryResult> {
  const rows = new Map<string, HistoryRow>();
  let truncated = false;
  for (const { name, path } of [...readProjects()].sort((a, b) => b.path.length - a.path.length)) {
    const window = await runHistory(path, options);
    truncated ||= window.truncated;
    for (const row of window.rows) if (!rows.has(row.sessionId)) rows.set(row.sessionId, { ...row, project: name });
  }
  const sorted = [...rows.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return windowOf(sorted.slice(0, options.limit), truncated || sorted.length > (options.limit ?? Infinity));
}

const windowOf = (rows: HistoryRow[], truncated: boolean): HistoryResult =>
  ({ rows, returned: rows.length, truncated, oldestUpdatedAt: rows.at(-1)?.updatedAt ?? null });

/** What the command gives. With `grep`, `limit` counts the sessions found, not those searched. */
export async function queryHistory({ projectPath, limit, since, grep }: Omit<HistoryArgs, "json">): Promise<HistoryResult> {
  const options = { since, limit: grep === undefined ? limit : Number.MAX_SAFE_INTEGER - 1 };
  const window: HistoryResult = projectPath === undefined ? await readAllProjects(options) : await runHistory(projectPath, options);
  if (grep === undefined) return window;
  const { found, unread } = await grepSessions(window.rows, grep, limit + 1);
  return { ...windowOf(found.slice(0, limit), found.length > limit), ...(unread > 0 && { unread }) };
}

export async function runHistory(
  projectPath: string,
  options: { limit?: number; since?: Date } = {},
): Promise<HistoryWindow> {
  const window = await readProjectHistory(projectPath, listByPath(projectPath), options);
  if (isErr(window)) throw new CliError(window.code as ErrCode, window.message, window.details);
  return window.value;
}

const LABEL_MAX = 120;

/** Concise text rendering: one line per session, newest-first as returned, and below it
 *  the message that `--grep` found. */
export function renderHistory({ rows, truncated, unread }: HistoryResult, projectPath: string | undefined): string {
  const lines = rows.map((s) => {
    // A live Claude session has its handle as its title.
    const name = s.title && s.title !== s.liveSessionName ? `${s.title}: ` : "";
    const cells = [
      `${s.updatedAt.slice(0, 16)}Z`, s.provider.padEnd(6), s.sessionId,
      ...(s.project ? [s.project] : []),
      ...(s.live ? [`* ${s.liveSessionName}`] : []),
      clampNotice(`${name}${s.summary}`, LABEL_MAX),
    ];
    const { match } = s;
    const found = match && `    ${match.messages} message${match.messages === 1 ? "" : "s"}, [${match.index}]${match.log ? ` of ${match.log}` : ""} ${match.role} ${match.types.join(",")}: ${match.text}`;
    return [cells.join("  "), ...(found ? [found] : [])].join("\n");
  });
  if (truncated) lines.push("(older sessions left out: --limit <n> gives more)");
  if (rows.length === 0) lines.push(`(no such sessions ${projectPath === undefined ? "in the registered projects" : `below ${projectPath}; --all: each registered project`})`);
  if (unread) lines.push(`(${unread} session${unread === 1 ? "" : "s"} could not be searched: ${unread === 1 ? "its log is" : "their logs are"} not readable)`);
  return lines.join("\n") + "\n";
}
