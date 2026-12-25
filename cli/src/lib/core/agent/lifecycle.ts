/** -> See: `doc/main/cli/lifecycle.md` */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, chmodSync, unlinkSync } from "fs";
import { dirname, join } from "path";
import { uniqueName } from "../unique-name.ts";
import { parse as parseToml } from "smol-toml";
import { packagedAssetPath, yacoExecutable } from "../../../package-root.ts";
import { ensureYacoHome } from "../paths/project-registry.ts";
import { agentWrapperPath } from "../paths/yaco-home.ts";
import { isLiveTextCommand, LIVE_TEXT_COMMAND } from "./live-text.ts";
import { getProvider } from "./providers/index.ts";
import { userHome } from "./providers/provider-home.ts";
import { shellEscape } from "./providers/shell-escape.ts";
import { replaceFile } from "../replace-file.ts";
import { resolveRepoRoot, runGit } from "../worktree/git.ts";
import { CliError, ErrCode } from "../errors.ts";

const HOOK_MARKER = "yaco-agent-hook";

/** Absolute, because a hook runs with the `PATH` of the provider. Not cached: `runInstall`
 * changes `$YACO_BIN_DIR` before the merge. */
function hookCommand(event: string): string {
  return `${yacoExecutable()} agent hook-event ${event}`;
}

export function readAgentWrapperScript(): string {
  const path = packagedAssetPath("scripts", "agent-wrapper.sh");
  if (!existsSync(path)) {
    throw new CliError(
      ErrCode.INTERNAL,
      `cannot locate ${path} — the yaco-cli install is incomplete; reinstall it`,
    );
  }
  return readFileSync(path, "utf-8");
}

/** Always by rename: each live session is a bash that reads this file by its offset, so a write
 * in place gives it text from the middle of another line. The temp file is beside it (EXDEV),
 * made with `wx` (no symlink, no file of another), and gets its mode before the rename. */
export function ensureAgentWrapperScript(): boolean {
  const path = agentWrapperPath();
  const content = readAgentWrapperScript();
  if (existsSync(path) && readFileSync(path, "utf-8") === content) return false;
  ensureYacoHome();
  const tmp = `${path}.${uniqueName()}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: "wx" });
  } catch (e) {
    // With EEXIST the file at that path is not ours: it must stay.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") rmSync(tmp, { force: true });
    throw e;
  }
  try {
    chmodSync(tmp, 0o755);
    renameSync(tmp, path);
  } catch (e) {
    // The temp file is ours here, also when the rename fails with EEXIST.
    rmSync(tmp, { force: true });
    throw e;
  }
  return true;
}

const TOOL_SCOPED_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "PreCompact",
  "PostCompact",
]);

/** `matcher` only for these: SessionStart compares it with the source of the start
 * (`startup|resume|clear|compact`), so a label there turns the hook off. */
function hookGroup(event: string, isAsync: boolean): Record<string, unknown> {
  if (event === "MessageDisplay") return { hooks: [{ type: "command", command: LIVE_TEXT_COMMAND, async: false, timeout: 1 }] };
  return {
    ...(TOOL_SCOPED_EVENTS.has(event) && { matcher: "*" }),
    hooks: [{ type: "command", command: hookCommand(event), async: isAsync, ...(event === "SessionEnd" && { timeout: 1 }) }],
  };
}

const CLAUDE_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "StopFailure",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "PreCompact",
  "PostCompact",
  "SessionEnd",
  "MessageDisplay",
] as const;
const CODEX_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "PreCompact",
  "PostCompact",
  "Stop",
] as const;

const CODEX_WARNING_SETTING = "suppress_unstable_features_warning = true\n";

function isYacoHookCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  return isLiveTextCommand(command) || /\sagent\s+hook-event\b/.test(command);
}

function isYacoOwnedGroup(group: any): boolean {
  if (group?.matcher === HOOK_MARKER) return true;
  if (!Array.isArray(group?.hooks)) return false;
  return group.hooks.some((h: any) => isYacoHookCommand(h?.command));
}

// The trust gate for the hooks review of Codex fails closed: yaco dismisses that screen only when
// each enabled hook of each source is exactly its own command. -> See: `doc/main/cli/lifecycle.md`

/** The whole command, not a part as in `isYacoHookCommand`: `evil && yaco agent hook-event Stop`
 * must not pass. */
function isCanonicalYacoHookCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const prefix = `${yacoExecutable()} agent hook-event `;
  if (!command.startsWith(prefix)) return false;
  return /^[A-Za-z]+$/.test(command.slice(prefix.length));
}

function isYacoHandler(h: any): boolean {
  if (h?.enabled === false) return true;
  if (h?.type !== "command") return false;
  return isCanonicalYacoHookCommand(h?.command);
}

function groupAllYaco(group: any): boolean {
  if (!Array.isArray(group?.hooks)) return false;
  return group.hooks.every(isYacoHandler);
}

type HookShape = "json" | "toml";

function eventValueAllYaco(value: unknown, shape: HookShape): boolean {
  if (shape === "json") {
    if (!Array.isArray(value)) return false;
    return value.every(groupAllYaco);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return groupAllYaco(value);
}

function containsHandlerKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsHandlerKeys);
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ("command" in o || "hooks" in o) return true;
    return Object.values(o).some(containsHandlerKeys);
  }
  return false;
}

/** `[hooks.state]` has the trusted hashes of Codex. A handler that is hidden there must not pass. */
function isTrustStateMap(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return !containsHandlerKeys(value);
}

const CODEX_HOOK_EVENT_SET: ReadonlySet<string> = new Set(CODEX_HOOK_EVENTS);

function hooksMapAllYaco(map: unknown, shape: HookShape): boolean {
  if (map === null || typeof map !== "object" || Array.isArray(map)) return false;
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (shape === "toml" && key === "state") {
      if (!isTrustStateMap(value)) return false;
      continue;
    }
    if (!CODEX_HOOK_EVENT_SET.has(key)) return false;
    if (!eventValueAllYaco(value, shape)) return false;
  }
  return true;
}

function codexHooksJsonAllYaco(path: string): boolean {
  if (!existsSync(path)) return true;
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return false;
  }
  if (parsed?.hooks === undefined) return true;
  return hooksMapAllYaco(parsed.hooks, "json");
}

function codexConfigTomlAllYaco(path: string): boolean {
  if (!existsSync(path)) return true;
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return false;
  }
  let parsed: any;
  try {
    parsed = parseToml(raw);
  } catch {
    return false;
  }
  if (parsed?.hooks === undefined) return true;
  return hooksMapAllYaco(parsed.hooks, "toml");
}

const withParents = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...withParents(dirname(dir))]);

/** That folder and its parents, and in a linked worktree also the same folders of the main
 * checkout. Codex stops at the root of the project, but a setting can move that root, so all
 * count. Null when git does not tell the main checkout. */
function codexProjectDirs(sessionPath: string): string[] | null {
  const dirs = withParents(sessionPath);
  const prefix = runGit(["rev-parse", "--show-prefix"], sessionPath);
  if (prefix.status !== 0) return dirs.some((dir) => existsSync(join(dir, ".git"))) ? null : dirs;
  const inMain = join(resolveRepoRoot(sessionPath), prefix.stdout.replace(/\n$/, ""));
  return [...new Set([...dirs, ...withParents(inMain)])];
}

export function codexHooksAllYacoOwned(sessionPath: string): boolean {
  const projectDirs = codexProjectDirs(sessionPath);
  return projectDirs !== null && [userHome(), ...projectDirs].every((dir) =>
    codexHooksJsonAllYaco(join(dir, ".codex", "hooks.json")) && codexConfigTomlAllYaco(join(dir, ".codex", "config.toml")));
}

function hookGroupEqual(a: any, b: any): boolean {
  if (!a || !b) return false;
  if (a.matcher !== b.matcher) return false;
  const ah = Array.isArray(a.hooks) ? a.hooks : [];
  const bh = Array.isArray(b.hooks) ? b.hooks : [];
  if (ah.length !== bh.length) return false;
  for (let i = 0; i < ah.length; i++) {
    if (ah[i]?.command !== bh[i]?.command) return false;
    if (ah[i]?.async !== bh[i]?.async) return false;
    if (ah[i]?.timeout !== bh[i]?.timeout) return false;
    if (ah[i]?.type !== bh[i]?.type) return false;
  }
  return true;
}

function withYacoGroup(groups: any[], target?: Record<string, unknown>): any[] {
  const next: any[] = [];
  let missing = target;
  for (const group of groups) {
    if (!isYacoOwnedGroup(group)) {
      next.push(group);
      continue;
    }
    if (missing) next.push(hookGroupEqual(group, missing) ? group : missing);
    missing = undefined;
    if (group.matcher === HOOK_MARKER) continue;
    const others = group.hooks.filter((h: any) => !isYacoHookCommand(h?.command));
    if (others.length > 0) next.push({ ...group, hooks: others });
  }
  return missing ? [...next, missing] : next;
}

function mergeYacoGroups(hooks: Record<string, any[]>, targets: Record<string, Record<string, unknown>>): boolean {
  let changed = false;
  for (const event of new Set([...Object.keys(hooks), ...Object.keys(targets)])) {
    const groups = hooks[event] ?? [];
    const next = withYacoGroup(groups, targets[event]);
    if (next.length === groups.length && next.every((group, i) => group === groups[i])) continue;
    if (next.length > 0) hooks[event] = next;
    else delete hooks[event];
    changed = true;
  }
  return changed;
}

/** By rename, because a running provider reads the file. In place where a rename cannot work: a
 * mount point, or a read-only folder. */
function writeProviderConfig(path: string, body: string): void {
  try {
    replaceFile(path, body);
  } catch (e) {
    if (!["EBUSY", "EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    writeFileSync(path, body);
  }
}

export function readHookConfig(path: string): Record<string, any> | null {
  if (!existsSync(path)) return {};
  let config: any;
  try {
    config = JSON.parse(readFileSync(path, "utf-8").trim() || "{}");
  } catch {
    return null;
  }
  if (config === null || typeof config !== "object" || Array.isArray(config)) return null;
  const isGroup = (group: unknown) => group !== null && typeof group === "object";
  const isEvent = (groups: unknown) => Array.isArray(groups) && groups.every(isGroup);
  return Object.values(config.hooks ?? {}).every(isEvent) ? config : null;
}

function installHooks(path: string, events: readonly string[], isAsync: boolean): boolean {
  const config = readHookConfig(path);
  if (!config) return false;
  if (!config.hooks || typeof config.hooks !== "object" || Array.isArray(config.hooks)) config.hooks = {};
  if (mergeYacoGroups(config.hooks, Object.fromEntries(events.map((event) => [event, hookGroup(event, isAsync)])))) {
    mkdirSync(dirname(path), { recursive: true });
    writeProviderConfig(path, JSON.stringify(config, null, 2) + "\n");
  }
  return true;
}

export function ensureClaudeHooks(): boolean {
  return installHooks(join(userHome(), ".claude", "settings.json"), CLAUDE_HOOK_EVENTS, true);
}

export function removeYacoHooks(path: string, dryRun: boolean): boolean {
  const config = readHookConfig(path);
  if (!config) {
    throw new CliError(ErrCode.INVALID, `${path} is not a valid hook config — repair it and run this again, nothing was changed`);
  }
  if (!config.hooks || !mergeYacoGroups(config.hooks, {})) return false;
  if (Object.keys(config.hooks).length === 0) delete config.hooks;
  if (!dryRun) writeProviderConfig(path, JSON.stringify(config, null, 2) + "\n");
  return true;
}

export function removeCodexWarningSetting(path: string, dryRun: boolean): boolean {
  const config = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (!config.startsWith(CODEX_WARNING_SETTING)) return false;
  if (dryRun) return true;
  if (config === CODEX_WARNING_SETTING && !lstatSync(path).isSymbolicLink()) unlinkSync(path);
  else writeProviderConfig(path, config.slice(CODEX_WARNING_SETTING.length));
  return true;
}

export function ensureCodexHooks(): boolean {
  if (!installHooks(join(userHome(), ".codex", "hooks.json"), CODEX_HOOK_EVENTS, false)) return false;
  const configPath = join(userHome(), ".codex", "config.toml");
  const exists = existsSync(configPath);
  const config = exists ? readFileSync(configPath, "utf-8") : "";
  if (config.includes("suppress_unstable_features_warning")) return true;
  // A rename would replace a link to a file that is not there yet.
  (exists ? writeProviderConfig : writeFileSync)(configPath, CODEX_WARNING_SETTING + config);
  return true;
}

export function ensureHooks(provider: string): boolean {
  ensureAgentWrapperScript();
  const hooks = getProvider(provider).hooks;
  if (!hooks || hooks.install()) return true;
  console.error(`Warning: ${hooks.configPath()} is not a valid hook config — yaco hooks not installed`);
  return false;
}

/** `YACO_BIN` comes from the environment of the tmux session: tmux would run a leading `VAR=val`
 * as a program. */
export function buildWrappedCommand(handle: string, createdAt: string, command: string): string {
  return `bash ${shellEscape(agentWrapperPath())} "${handle}" "${createdAt}" ${command}`;
}

export {
  HOOK_MARKER,
  CLAUDE_HOOK_EVENTS,
  hookCommand,
};
