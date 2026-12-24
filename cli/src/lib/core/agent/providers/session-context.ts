/** One provider log record → what it changes in the state of the session that a TUI shows
 *  below its input: model, context left, permission mode and folder.
 *
 *  All provider differences of that state end here: the name of a model, the size of its
 *  window, how the TUI counts what is left, and the words for a mode.
 *
 *  -> See: `doc/main/cli/providers.md#model-and-context`. */

import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { userHome } from "./provider-home.ts";

export interface ContextTokens {
  used: number;
  /** What the agent can fill before it compacts, a setting of the user. Null when it is
   *  not known. */
  window: number | null;
  /** The percent that the TUI shows as left; null without a window. */
  left: number | null;
}

/** What the agent may do without asking, in the words of its TUI. `tone` is what they mean:
 *  nothing is asked at all, only edits pass, a classifier decides, only plans, only reads. */
export interface PermissionMode {
  text: string;
  tone: "bypass" | "edits" | "auto" | "plan" | "read";
}

/** A field that is absent did not change. */
export interface SessionContext {
  model?: string;
  /** Null when the model has none. */
  effort?: string | null;
  /** Null after a compact, until the next answer tells the new number. */
  tokens?: ContextTokens | null;
  /** Null for the default mode, and when it is not known. */
  mode?: PermissionMode | null;
  cwd?: WorkingFolder;
}

/** Where the agent worked at the time of the record. */
export interface WorkingFolder {
  /** Absolute. */
  path: string;
  ts: string;
}

/** Provider JSON is external input with no schema. */
type Json = any;

function contextTokens(used: number, window: number | null, base = 0): ContextTokens {
  if (window === null || window <= base) return { used, window: null, left: null };
  const left = Math.round((100 * (window - Math.max(used, base))) / (window - base));
  return { used, window, left: Math.max(0, left) };
}

function folderOf(cwd: Json, ts: Json): Pick<SessionContext, "cwd"> {
  return typeof cwd === "string" && isAbsolute(cwd) && typeof ts === "string" ? { cwd: { path: cwd, ts } } : {};
}

const isCount = (n: Json): n is number => Number.isSafeInteger(n) && n >= 0;

function modelOf(model: Json, effort: Json): Pick<SessionContext, "model" | "effort"> {
  return typeof model === "string" ? { model, effort: typeof effort === "string" ? effort : null } : {};
}

// -- Claude --

/** Claude Code refuses a smaller setting. */
const CLAUDE_MIN_WINDOW = 100_000;

/** The auto-compact window that the user set for `model`, from which the TUI counts.
 *  A value for the model wins over the one for all models, and "auto" names no size.
 *  Source: https://code.claude.com/docs/en/settings-reference (2026-12-24). */
async function claudeWindow(model: string): Promise<number | null> {
  try {
    const settings: Json = JSON.parse(await readFile(join(userHome(), ".claude", "settings.json"), "utf-8"));
    const window = settings.modelSettings?.[model]?.autoCompactWindow ?? settings.autoCompactWindow;
    return isCount(window) && window >= CLAUDE_MIN_WINDOW ? window : null;
  } catch {
    return null; // No settings, or none that can be read: the window is not known.
  }
}

/** `claude-opus-5-6` → "Opus 5.6". An id of another form stays as it is. */
function claudeModelName(id: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id) ?? [];
  if (!family) return id;
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

const CLAUDE_MODES = new Map<string, PermissionMode>([
  ["bypassPermissions", { text: "bypass permissions on", tone: "bypass" }],
  ["dontAsk", { text: "don't ask on", tone: "bypass" }],
  ["acceptEdits", { text: "accept edits on", tone: "edits" }],
  ["auto", { text: "auto mode on", tone: "auto" }],
  ["plan", { text: "plan mode on", tone: "plan" }],
]);

/** A prompt has the mode, and a record `permission-mode` has a change during a turn. Nothing
 *  is logged at the key press itself. */
function claudeMode({ permissionMode: id }: Json): Pick<SessionContext, "mode"> {
  return typeof id === "string" ? { mode: CLAUDE_MODES.get(id) ?? null } : {};
}

/** `model` is the id without its date here, and `tokens` has no window: the log does not
 *  say it. `resolveClaudeContext` completes both. */
export function claudeContext(e: Json): SessionContext {
  if (e.isSidechain) return {};
  return { ...claudeMode(e), ...folderOf(e.cwd, e.timestamp), ...claudeTokens(e) };
}

function claudeTokens(e: Json): SessionContext {
  if (e.type === "system" && e.subtype === "compact_boundary") return { tokens: null };
  const { model, usage } = e.message ?? {};
  if (e.type !== "assistant" || typeof model !== "string" || model === "<synthetic>") return {};
  const used = [usage?.input_tokens, usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens]
    .reduce((sum: number, n: Json) => sum + (isCount(n) ? n : 0), 0);
  if (used === 0) return {};
  return { ...modelOf(model.replace(/-\d{8}$/, ""), e.effort), tokens: contextTokens(used, null) };
}

/** The model and the tokens of a page come from the same records, so tokens have a model. */
export async function resolveClaudeContext(context: SessionContext): Promise<SessionContext> {
  const { model, tokens } = context;
  if (model === undefined) return context;
  return {
    ...context,
    model: claudeModelName(model),
    ...(tokens && { tokens: contextTokens(tokens.used, await claudeWindow(model)) }),
  };
}

// -- Codex --

/** What each Codex request holds before the user types. The TUI counts from there, so
 *  that a new session has 100% left (`BASELINE_TOKENS` in codex-rs). */
const CODEX_BASE_TOKENS = 12_000;

/** The footer of the TUI names the sandbox. `Workspace` is the default. */
const CODEX_MODES = new Map<string, PermissionMode>([
  ["danger-full-access", { text: "Full Access", tone: "bypass" }],
  ["read-only", { text: "Read Only", tone: "read" }],
]);

function codexTurn({ model, effort, cwd, sandbox_policy: sandbox }: Json, ts: Json): SessionContext {
  return {
    ...modelOf(model, effort),
    ...folderOf(cwd, ts),
    ...(typeof sandbox?.type === "string" && { mode: CODEX_MODES.get(sandbox.type) ?? null }),
  };
}

/** A `token_count` with the new number follows a `compacted` record. The item
 *  `ContextCompaction` comes after both, so it says nothing here. */
export function codexContext(e: Json): SessionContext {
  const { payload } = e;
  if (e.type === "turn_context") return codexTurn(payload ?? {}, e.timestamp);
  if (e.type === "compacted") return { tokens: null };
  if (e.type !== "event_msg" || payload?.type !== "token_count") return {};
  const used = payload.info?.last_token_usage?.total_tokens;
  const window = payload.info?.model_context_window;
  return isCount(used) ? { tokens: contextTokens(used, isCount(window) ? window : null, CODEX_BASE_TOKENS) } : {};
}
