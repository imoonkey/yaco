/** -> See: `doc/main/cli/providers.md#session-state` */

import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { stripAnsi } from "../model.ts";
import { inputBoxOpen } from "./input-box.ts";
import { userHome } from "./provider-home.ts";

export interface ContextTokens {
  used: number;
  window: number | null;
  left: number | null;
}

export interface PermissionMode {
  text: string;
  tone: "bypass" | "edits" | "auto" | "plan" | "read";
}

export interface SessionContext {
  model?: string;
  effort?: string | null;
  tokens?: ContextTokens | null;
  mode?: PermissionMode | null;
  cwd?: WorkingFolder;
}

export interface WorkingFolder {
  path: string;
  ts: string;
}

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

const CLAUDE_MIN_WINDOW = 100_000;

async function claudeWindow(model: string): Promise<number | null> {
  try {
    const settings: Json = JSON.parse(await readFile(join(userHome(), ".claude", "settings.json"), "utf-8"));
    const window = settings.modelSettings?.[model]?.autoCompactWindow ?? settings.autoCompactWindow;
    return isCount(window) && window >= CLAUDE_MIN_WINDOW ? window : null;
  } catch {
    return null; // No settings, or none that can be read: the window is not known.
  }
}

function claudeModelName(id: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id) ?? [];
  if (!family) return id;
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

function claudeModelId(name: string): string {
  const [, family, major, minor] = /^([A-Z][a-z]+) (\d+)(?:\.(\d+))?$/.exec(name) ?? [];
  if (!family) return name;
  return ["claude", family.toLowerCase(), major, minor].filter(Boolean).join("-");
}

const CLAUDE_MODES = new Map<string, PermissionMode>([
  ["bypassPermissions", { text: "bypass permissions on", tone: "bypass" }],
  ["dontAsk", { text: "don't ask on", tone: "bypass" }],
  ["acceptEdits", { text: "accept edits on", tone: "edits" }],
  ["auto", { text: "auto mode on", tone: "auto" }],
  ["plan", { text: "plan mode on", tone: "plan" }],
]);

const CLAUDE_FOOTER_MODE = /^ {1,2}(?:⏵⏵|⏸) (.+? on)(?=\s|…|$)/;
const FOOTER_ROWS = 4;

/** The footer of Claude has a change by Shift+Tab, which the log has only at the next prompt.
 * Undefined: the footer says something else now. */
export function shownMode(rawScreen: string, providerId: string): PermissionMode | null | undefined {
  if (providerId !== "claude" || !inputBoxOpen(rawScreen, providerId)) return undefined;
  const rows = stripAnsi(rawScreen).split("\n").filter((line) => line.trim() !== "").slice(-FOOTER_ROWS);
  const text = rows.flatMap((row) => CLAUDE_FOOTER_MODE.exec(row)?.[1] ?? []).at(-1);
  return text === "manual mode on" ? null : [...CLAUDE_MODES.values()].find((mode) => mode.text === text);
}

function claudeMode({ permissionMode: id }: Json): Pick<SessionContext, "mode"> {
  return typeof id === "string" ? { mode: CLAUDE_MODES.get(id) ?? null } : {};
}

export function claudeContext(e: Json): SessionContext {
  if (e.isSidechain) return {};
  return { ...claudeMode(e), ...folderOf(e.cwd, e.timestamp), ...claudeTokens(e), ...claudeChange(e) };
}

const CLAUDE_MODEL_SET = /^<local-command-stdout>Set model to `([^`]+)`(?:.* with `(\w+)` effort)?/;
const CLAUDE_EFFORT_SET = /^<local-command-stdout>Set effort level to (\w+)/;

/** What `/model` and `/effort` answer: the next turn is the first one that has it in its records. */
function claudeChange(e: Json): SessionContext {
  const text = e.type === "user" ? e.message?.content : undefined;
  if (typeof text !== "string") return {};
  const [, name, effort = CLAUDE_EFFORT_SET.exec(text)?.[1]] = CLAUDE_MODEL_SET.exec(text) ?? [];
  return { ...(name && { model: claudeModelId(name) }), ...(effort && { effort }) };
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

export async function resolveClaudeContext(context: SessionContext): Promise<SessionContext> {
  const { model, tokens } = context;
  if (model === undefined) return context;
  return {
    ...context,
    model: claudeModelName(model),
    ...(tokens && { tokens: contextTokens(tokens.used, await claudeWindow(model)) }),
  };
}

const CODEX_BASE_TOKENS = 12_000;

const CODEX_MODES = new Map<string, PermissionMode>([
  ["danger-full-access", { text: "Full Access", tone: "bypass" }],
  ["read-only", { text: "Read Only", tone: "read" }],
]);
const CODEX_PLAN_MODE: PermissionMode = { text: "Plan mode", tone: "plan" };

const codexMode = (sandbox: string | undefined, collaboration: Json): PermissionMode | null =>
  collaboration?.mode === "plan" ? CODEX_PLAN_MODE : CODEX_MODES.get(sandbox ?? "") ?? null;

function codexTurn({ model, effort, cwd, sandbox_policy: sandbox, collaboration_mode: collaboration }: Json, ts: Json): SessionContext {
  return {
    ...modelOf(model, effort),
    ...folderOf(cwd, ts),
    ...(typeof sandbox?.type === "string" && { mode: codexMode(sandbox.type, collaboration) }),
  };
}

/** The user can change these between two turns. The profile has no name of the sandbox. */
function codexSettings({ model, reasoning_effort: effort, permission_profile: profile, collaboration_mode: collaboration }: Json): SessionContext {
  const entries = profile?.type === "managed" ? profile.file_system?.entries : undefined;
  const isReadOnly = Array.isArray(entries) && entries.every((entry: Json) => entry?.access === "read");
  const sandbox = profile?.type === "disabled" ? "danger-full-access" : isReadOnly ? "read-only" : undefined;
  return { ...modelOf(model, effort), ...(profile && { mode: codexMode(sandbox, collaboration) }) };
}

/** A `token_count` with the new number follows a `compacted` record. The item
 *  `ContextCompaction` comes after both, so it says nothing here. */
export function codexContext(e: Json): SessionContext {
  const { payload } = e;
  if (e.type === "turn_context") return codexTurn(payload ?? {}, e.timestamp);
  if (e.type === "compacted") return { tokens: null };
  if (e.type !== "event_msg") return {};
  if (payload?.type === "thread_settings_applied") return codexSettings(payload.thread_settings ?? {});
  if (payload?.type !== "token_count") return {};
  const used = payload.info?.last_token_usage?.total_tokens;
  const window = payload.info?.model_context_window;
  return isCount(used) ? { tokens: contextTokens(used, isCount(window) ? window : null, CODEX_BASE_TOKENS) } : {};
}
