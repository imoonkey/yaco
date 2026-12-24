/** `yaco agent messages <name|id>` — structured navigation of a session's full
 *  message history, read from the provider's JSONL log (never PTY capture). The
 *  session can have ended.
 *
 *  Two modes: `--meta` (default) lists token-cheap rows `{index, role, types,
 *  chars}` with optional `--preview`/`--full`/`--ts`; `--index <i>` returns one full
 *  message. Indices are stable absolute ordinals in the kept-row sequence;
 *  filters (`--role`/`--type`/`--range`/`--last`) change which rows are shown, never an
 *  index. Text rendering is compact (single-letter role, human-readable chars,
 *  first-absolute-then-relative timestamps) while `--json` stays exact. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import {
  readMessageRows,
  type MessageFilter,
  type MessagesRange,
} from "../../lib/core/agent/providers/message-read.ts";
import { isErr } from "../../lib/core/result.ts";
import { isValidSessionHandle, validateName } from "../../lib/core/agent/model.ts";
import { sessionLogs, sourceOf, type SessionLogs } from "../../lib/core/agent/providers/session-logs.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { runHistory } from "./history.ts";
import type {
  MessageFull,
  MessageMeta,
  MessageRole,
  MessagesSummary,
} from "../../lib/core/agent/providers/types.ts";

export const MESSAGES_USAGE =
  "yaco agent messages <name|id> [--role user|assistant] [--type <t>[,<t>]] " +
  "[--range a..b] [--last <n>] [--full|--preview[=N]] [--ts] [--json]\n" +
  "  or: yaco agent messages <name> --index <i>   (i may be negative; -1 = last)\n" +
  "  or: yaco agent messages <name> --role assistant --type text --index -1   (the last one of these)\n" +
  "  or: yaco agent messages <name> --summary     (session shape + prompt landmarks)\n" +
  "<name|id>: a live session, or one that has ended: its id, the start of its id (8 characters or more), " +
  "or its name in this project. `yaco agent history` lists them.\n" +
  "Types: text, thinking, tool_use, tool_result. The last 20 messages without tools: --type text --last 20 --full; with the commands, without their output: --type text,tool_use --full\n" +
  "Rows have no text without --full or --preview. --range counts all messages, --last only the rows that the filters keep.";

const PREVIEW_DEFAULT = 100;

export type MessagesMode =
  | { kind: "meta"; role?: MessageRole; type?: string; range?: MessagesRange; last?: number; preview?: number; full?: true; ts: boolean }
  | { kind: "index"; index: number; role?: MessageRole; type?: string }
  | { kind: "summary" };

export interface MessagesArgs {
  handle: string;
  mode: MessagesMode;
}

function usage(detail: string): CliError {
  return new CliError(ErrCode.USAGE, `${detail}\nUsage: ${MESSAGES_USAGE}`);
}

/** A value that must be present and not flag-like (role/type/preview). */
function requireValue(label: string, v: string | undefined): string {
  if (v === undefined || v === "" || v.startsWith("-")) throw usage(`${label} requires a value`);
  return v;
}

/** `--index <i>` / `--range a..b` values legitimately start with `-`, so these
 *  consume the next token unconditionally and validate by shape. */
function parseIndexValue(v: string | undefined): number {
  if (v === undefined || !/^-?\d+$/.test(v)) throw usage(`--index requires an integer (got: ${v ?? "<missing>"})`);
  const n = Number.parseInt(v, 10);
  if (!Number.isSafeInteger(n)) throw usage(`--index out of range: ${v}`);
  return n;
}

function parseRangeValue(v: string | undefined): MessagesRange {
  if (v === undefined || !/^(-?\d+)?\.\.(-?\d+)?$/.test(v)) {
    throw usage(`--range must be a..b (got: ${v ?? "<missing>"})`);
  }
  const [a, b] = v.split("..");
  return { from: a ? Number.parseInt(a, 10) : null, to: b ? Number.parseInt(b, 10) : null };
}

function parseRoleValue(v: string): MessageRole {
  if (v !== "user" && v !== "assistant") throw usage(`--role must be user|assistant (got: ${v})`);
  return v;
}

function parseCount(label: string, v: string): number {
  if (!/^[1-9]\d*$/.test(v)) throw usage(`${label} must be a positive integer`);
  return Number.parseInt(v, 10);
}

/** Strict allowlist parser. Exactly one handle plus only the documented flags;
 *  any other flag-like token or extra positional is USAGE. */
export function parseMessagesArgs(args: string[]): MessagesArgs {
  let handle: string | undefined;
  let metaSeen = false;
  let summarySeen = false;
  let index: number | undefined;
  let role: MessageRole | undefined;
  let type: string | undefined;
  let range: MessagesRange | undefined;
  let last: number | undefined;
  let preview: number | undefined;
  let full: true | undefined;
  let ts = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") continue; // envelope mode is the dispatcher's concern
    if (arg === "--meta") { metaSeen = true; continue; }
    if (arg === "--summary") { summarySeen = true; continue; }
    if (arg === "--ts") { ts = true; continue; }
    if (arg === "--index") { index = parseIndexValue(args[++i]); continue; }
    if (arg.startsWith("--index=")) { index = parseIndexValue(arg.slice("--index=".length)); continue; }
    if (arg === "--range") { range = parseRangeValue(args[++i]); continue; }
    if (arg.startsWith("--range=")) { range = parseRangeValue(arg.slice("--range=".length)); continue; }
    if (arg === "--role") { role = parseRoleValue(requireValue("--role", args[++i])); continue; }
    if (arg.startsWith("--role=")) { role = parseRoleValue(requireValue("--role", arg.slice("--role=".length))); continue; }
    if (arg === "--type") { type = requireValue("--type", args[++i]); continue; }
    if (arg.startsWith("--type=")) { type = requireValue("--type", arg.slice("--type=".length)); continue; }
    if (arg === "--preview") { preview = PREVIEW_DEFAULT; continue; }
    if (arg.startsWith("--preview=")) { preview = parseCount("--preview", arg.slice("--preview=".length)); continue; }
    if (arg === "--full") { full = true; continue; }
    if (arg === "--last") { last = parseCount("--last", requireValue("--last", args[++i])); continue; }
    if (arg.startsWith("--last=")) { last = parseCount("--last", arg.slice("--last=".length)); continue; }
    if (arg.startsWith("-")) throw usage(`unknown flag: ${arg}`);
    if (handle === undefined) { handle = arg; continue; }
    throw usage(`unexpected argument: ${arg}`);
  }

  if (handle === undefined) throw usage("a session name is required");

  const hasFilter = role !== undefined || type !== undefined;
  const hasMetaFlags = metaSeen || range !== undefined || last !== undefined || preview !== undefined || full || ts;
  if (full && preview !== undefined) throw usage("--full and --preview exclude each other");

  if (summarySeen) {
    if (index !== undefined || hasFilter || hasMetaFlags) throw usage("--summary takes no other flags");
    return { handle, mode: { kind: "summary" } };
  }
  if (index !== undefined) {
    if (hasMetaFlags) throw usage("--index takes no other flag than --role and --type");
    if (hasFilter && index >= 0) throw usage("--role and --type need a negative --index: a positive one names one message");
    return { handle, mode: { kind: "index", index, role, type } };
  }
  return { handle, mode: { kind: "meta", role, type, range, last, preview, full, ts } };
}

type MessageSource = Parameters<typeof readMessageRows>[0];

/** The characters that name one id of a home with thousands of them. */
const MIN_ID_PREFIX = 8;

/** Resolve a session: the live one of this handle, else one that has ended. A name that is
 *  no handle never reaches a path: it can only be a title, or it is USAGE. Whether
 *  the provider has a message reader is `readMessageRows`' answer — one
 *  authority, so the CLI and the app cannot disagree about it. */
async function resolveMessages(name: string): Promise<MessageSource> {
  const isHandle = isValidSessionHandle(name);
  const state = isHandle ? readState(name) : null;
  if (state) return state;
  const byId = !isHandle || name.length < MIN_ID_PREFIX ? [] : [...sessionLogs(name).values()];
  const [log, ...others] = byId.length > 0 ? byId : await logsOfName(name);
  if (!log) {
    validateName(name);
    throw new CliError(ErrCode.NOT_FOUND, `no session "${name}", live or ended, in this project. ` +
      "`yaco agent history` lists them (--all: of each project; --grep <text>: by their text); their id works from any folder.");
  }
  if (others.length > 0) {
    const ids = [log, ...others].map(({ provider, sessionId }) => `  ${provider}  ${sessionId}`).join("\n");
    throw new CliError(ErrCode.CONFLICT, `"${name}" fits ${others.length + 1} sessions; use an id:\n${ids}`);
  }
  return sourceOf(log, name);
}

/** The sessions of this project that have the title `name`, the newest first. */
async function logsOfName(name: string): Promise<SessionLogs[]> {
  const { rows } = await runHistory(process.cwd(), { limit: Number.MAX_SAFE_INTEGER - 1 });
  const named = rows.filter(({ title }) => title === name);
  if (named.length === 0) return [];
  const logs = sessionLogs();
  return named.flatMap(({ sessionId }) => logs.get(sessionId) ?? []);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

type MessageRow = MessageMeta & Partial<Pick<MessageFull, "text">>;

function toMeta(row: MessageFull, { preview, full, ts }: Extract<MessagesMode, { kind: "meta" }>): MessageRow {
  const meta: MessageRow = { index: row.index, role: row.role, types: row.types, chars: row.chars };
  if (ts && row.ts !== null) meta.ts = row.ts;
  if (preview !== undefined) meta.preview = collapse(row.text).slice(0, preview);
  if (full) meta.text = row.text;
  return meta;
}

/** Which rows the shared read should return for a mode. `--summary` is computed
 *  over the whole inventory. A negative `--index` counts from the end of these rows. */
function filterFor(mode: MessagesMode): MessageFilter {
  switch (mode.kind) {
    case "meta": return { role: mode.role, type: mode.type, range: mode.range };
    case "index": return { role: mode.role, type: mode.type };
    case "summary": return {};
  }
}

export async function runMessages(args: MessagesArgs): Promise<MessageRow[] | MessageFull | MessagesSummary> {
  const mode = args.mode;
  const state = await resolveMessages(args.handle);
  const rows = await readMessageRows(state, filterFor(mode));
  if (isErr(rows)) throw new CliError(rows.code as ErrCode, rows.message, rows.details);

  if (mode.kind === "summary") return summarize(rows.value);

  if (mode.kind === "index") {
    const n = rows.value.length;
    const i = mode.index < 0 ? mode.index + n : mode.index;
    const row = rows.value[i];
    if (i < 0 || !row) {
      throw new CliError(ErrCode.NOT_FOUND, `index ${mode.index} out of range (${n} message${n === 1 ? "" : "s"})`);
    }
    return row;
  }

  return rows.value.slice(mode.last === undefined ? 0 : -mode.last).map((r) => toMeta(r, mode));
}

/** Constant-size session orientation: role/kind/tool histograms, the empty-row
 *  noise floor, and the prompt-landmark indices (real user messages — role
 *  user, not a tool_result). */
function summarize(rows: MessageFull[]): MessagesSummary {
  const roles = { assistant: 0, user: 0 };
  const kinds: Record<string, number> = {};
  const tools: Record<string, number> = {};
  const prompts: number[] = [];
  let empty = 0;
  let chars = 0;
  let toolResults = 0;

  for (const row of rows) {
    roles[row.role]++;
    chars += row.chars;
    if (row.chars === 0) empty++;

    const bucket = (row.types[0] ?? "empty").split(":")[0]!;
    kinds[bucket] = (kinds[bucket] ?? 0) + 1;
    for (const t of row.types) {
      if (t.startsWith("tool_use:")) {
        const name = t.slice("tool_use:".length);
        tools[name] = (tools[name] ?? 0) + 1;
      }
    }

    if (row.role === "user") {
      if (row.types.includes("tool_result")) toolResults++;
      else prompts.push(row.index);
    }
  }

  return { total: rows.length, roles, toolResults, kinds, tools, empty, chars, prompts };
}

// -- Text rendering (compact; --json stays exact) --

/** Largest 1–2 units of a millisecond gap: `5s`, `2m`, `2m5s`, `1h3m`, `3d4h`. */
function formatDelta(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d${h % 24}h` : `${d}d`;
}

/** One ts cell per row: first timestamped row absolute (HH:MM:SS, date-prefixed
 *  only when the shown rows span more than one calendar day), later rows a `+Δ`
 *  from the previous timestamped row; null/unparseable → `-`. */
function tsColumn(rows: MessageMeta[]): string[] {
  const days = new Set<string>();
  for (const r of rows) {
    if (r.ts === undefined) continue;
    const t = Date.parse(r.ts);
    if (!Number.isNaN(t)) days.add(new Date(t).toISOString().slice(0, 10));
  }
  const spansDays = days.size > 1;

  let prev: number | null = null;
  return rows.map((r) => {
    if (r.ts === undefined) return "-";
    const t = Date.parse(r.ts);
    if (Number.isNaN(t)) return "-";
    let cell: string;
    if (prev === null) {
      const iso = new Date(t).toISOString();
      cell = spansDays ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : iso.slice(11, 19);
    } else {
      cell = `+${formatDelta(t - prev)}`;
    }
    prev = t;
    return cell;
  });
}

function humanChars(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function renderMetaTable(rows: MessageMeta[], opts: { ts: boolean; preview: boolean }): string {
  if (rows.length === 0) return "(no messages)\n";
  const idxW = Math.max(...rows.map((r) => String(r.index).length));
  const charCells = rows.map((r) => humanChars(r.chars));
  const charW = Math.max(...charCells.map((c) => c.length));
  const tsCells = opts.ts ? tsColumn(rows) : null;
  const tsW = tsCells ? Math.max(...tsCells.map((c) => c.length)) : 0;

  const lines = rows.map((r, i) => {
    const idx = String(r.index).padStart(idxW);
    const role = r.role === "assistant" ? "A" : "U";
    const ts = tsCells ? `  ${tsCells[i]!.padEnd(tsW)}` : "";
    const chars = charCells[i]!.padStart(charW);
    const types = r.types.join(",");
    const preview = opts.preview && r.preview ? `  ${r.preview}` : "";
    return `${idx}  ${role}${ts}  ${chars}  ${types}${preview}`;
  });
  return `${lines.join("\n")}\n`;
}

/** Each message with its complete text. */
function renderFull(rows: MessageRow[]): string {
  if (rows.length === 0) return "(no messages)\n";
  return rows.map(({ index, role, types, ts, text }) =>
    `[${index}] ${role} ${types.join(",")}${ts ? `  ${ts}` : ""}\n${text}\n`).join("\n");
}

/** `name N · name N` histogram, descending by count. */
function histogram(m: Record<string, number>): string {
  const entries = Object.entries(m).sort((a, b) => b[1] - a[1]);
  return entries.length ? entries.map(([n, c]) => `${n} ${c}`).join(" · ") : "(none)";
}

export function renderSummary(s: MessagesSummary): string {
  const prompts = s.prompts.length ? s.prompts.join(" ") : "(none)";
  return [
    `${s.total} messages · ${humanChars(s.chars)} chars · ${s.empty} empty`,
    `roles:   assistant ${s.roles.assistant} · user ${s.roles.user} (${s.toolResults} tool results, ${s.prompts.length} prompts)`,
    `kinds:   ${histogram(s.kinds)}`,
    `tools:   ${histogram(s.tools)}`,
    `prompts: ${prompts}`,
  ].join("\n") + "\n";
}

/** Render each mode's result for text output. */
export function renderMessages(args: MessagesArgs, result: MessageRow[] | MessageFull | MessagesSummary): string {
  if (args.mode.kind === "summary") return renderSummary(result as MessagesSummary);
  if (args.mode.kind === "index") return (result as MessageFull).text;
  if (args.mode.full) return renderFull(result as MessageRow[]);
  return renderMetaTable(result as MessageMeta[], {
    ts: args.mode.ts,
    preview: args.mode.preview !== undefined,
  });
}
