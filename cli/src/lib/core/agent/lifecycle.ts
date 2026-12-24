/** The wrapper is a shell script, because its EXIT trap must run also when the pane ends
 * abruptly. -> See: `doc/main/cli/lifecycle.md` */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, chmodSync, unlinkSync, rmdirSync } from "fs";
import { dirname, join } from "path";
import { randomUUID } from "crypto";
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
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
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

function makeHookEntry(event: string, async_: boolean, timeout?: number): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    type: "command",
    command: hookCommand(event),
    async: async_,
  };
  if (timeout !== undefined) entry.timeout = timeout;
  return entry;
}

/** No `matcher`: SessionStart compares it with the source of the start
 * (`startup|resume|clear|compact`), so a label there turns the hook off. */
function yacoHookGroup(event: string, async_ = true): Record<string, unknown> {
  return {
    hooks: [makeHookEntry(event, async_)],
  };
}

function yacoToolHookGroup(event: string, async_ = true): Record<string, unknown> {
  return {
    matcher: "*",
    hooks: [makeHookEntry(event, async_)],
  };
}

/** Their `matcher` is a filter for the content (tool name, notification type, compaction
 * trigger): "*" takes all. */
const TOOL_SCOPED_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "PreCompact",
  "PostCompact",
]);

function yacoSessionEndHookGroup(event: string): Record<string, unknown> {
  return {
    hooks: [makeHookEntry(event, true, 1)],
  };
}

/** In seconds. Claude runs it for each piece of text, also when no Chat looks. */
const LIVE_TEXT_TIMEOUT = 1;
function liveTextHookGroup(): Record<string, unknown> {
  return { hooks: [{ type: "command", command: LIVE_TEXT_COMMAND, async: false, timeout: LIVE_TEXT_TIMEOUT }] };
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

/** Goes at the start of `~/.codex/config.toml`. */
const CODEX_WARNING_SETTING = "suppress_unstable_features_warning = true\n";

/** Of any executable. The live text command only appends a line, so it has another form. */
function isYacoHookCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  return isLiveTextCommand(command) || /\bagent\s+hook-event\b/.test(command);
}

/** The `matcher` is that of old installs, which made SessionStart silent. */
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

/** A disabled handler never runs, so it can be any. */
function isYacoHandler(h: any): boolean {
  if (h?.enabled === false) return true;
  if (h?.type !== "command") return false;
  return isCanonicalYacoHookCommand(h?.command);
}

function groupAllYaco(group: any): boolean {
  if (!Array.isArray(group?.hooks)) return false;
  return group.hooks.every(isYacoHandler);
}

/** Each source has one shape only: a value in the shape of the other is not trusted. */
type HookShape = "json" | "toml";

/** `hooks.json` has a list of groups. The TOML parser makes one group `{ hooks: handler[] }` from
 * `[[hooks.<Event>.hooks]]`. */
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

/** A handler of any other event is not from yaco. */
const CODEX_HOOK_EVENT_SET: ReadonlySet<string> = new Set(CODEX_HOOK_EVENTS);

/** `state` is allowed only in config.toml, and is checked too. */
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

/** No file adds nothing. One that does not parse blocks. */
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

/** yaco never writes inline hooks, so one is of the user, and gets the same check. A file that
 * does not parse blocks. */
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

/** False when a source cannot be read or has another handler: a person must then decide. Hooks of
 * plugins are not looked at; yaco never installs them. */
export function codexHooksAllYacoOwned(sessionPath: string): boolean {
  const projectDirs = codexProjectDirs(sessionPath);
  return projectDirs !== null && [userHome(), ...projectDirs].every((dir) =>
    codexHooksJsonAllYaco(join(dir, ".codex", "hooks.json")) && codexConfigTomlAllYaco(join(dir, ".codex", "config.toml")));
}

/** A difference is an old command, which the install replaces at its place. */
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

/** Exactly one yaco group, at the place of the first one, or none without `target`. A hook of the
 * user in a yaco group stays, in a group of its own. */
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

export function cleanupDeprecatedHooks(settings: Record<string, any>, claudeDir: string): boolean {
  let changed = false;

  if (settings.hooks && typeof settings.hooks === "object" && !Array.isArray(settings.hooks)) {
    for (const event of Object.keys(settings.hooks)) {
      const groups = settings.hooks[event];
      if (!Array.isArray(groups)) continue;
      const before = groups.length;
      settings.hooks[event] = groups.filter((group: any) => {
        if (group.matcher) return true;
        return !group.hooks?.some((h: any) =>
          typeof h.command === "string" && h.command.includes("on-stop.sh"),
        );
      });
      if (settings.hooks[event].length !== before) changed = true;
    }
  }

  const deprecatedHook = join(claudeDir, "hooks", "on-stop.sh");
  if (existsSync(deprecatedHook)) {
    try {
      unlinkSync(deprecatedHook);
      const hooksDir = join(claudeDir, "hooks");
      if (existsSync(hooksDir) && readdirSync(hooksDir).length === 0) {
        rmdirSync(hooksDir);
      }
    } catch { /* best effort */ }
  }

  return changed;
}

/** Old installs left `bash ".../hook-v2.sh"` in the configs: each event would run two hooks. All
 * other groups stay, also empty ones. */
export function dropLegacyMultmuxHooks(hooks: Record<string, any>): boolean {
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return false;
  let changed = false;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const next: any[] = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) {
        next.push(group);
        continue;
      }
      const kept = group.hooks.filter(
        (h: any) => !(typeof h?.command === "string" && h.command.includes("hook-v2.sh")),
      );
      if (kept.length === group.hooks.length) {
        next.push(group);
        continue;
      }
      changed = true;
      if (kept.length > 0) next.push({ ...group, hooks: kept });
    }
    hooks[event] = next;
  }
  return changed;
}

/** `{}` when there is no file or a blank one. Null when it does not have the shape `{ hooks: {
 * <Event>: group[] } }`: only its owner can repair it. */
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

/** False when the file is not a valid config; it then stays as it is. */
export function ensureClaudeHooks(): boolean {
  const claudeDir = join(userHome(), ".claude");
  const settingsPath = join(claudeDir, "settings.json");

  if (!existsSync(claudeDir)) mkdirSync(claudeDir, { recursive: true });

  const settings = readHookConfig(settingsPath);
  if (!settings) return false;

  if (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks)) {
    settings.hooks = {};
  }
  let changed = mergeYacoGroups(settings.hooks, Object.fromEntries(CLAUDE_HOOK_EVENTS.map((event) => [
    event,
    event === "SessionEnd" ? yacoSessionEndHookGroup(event)
      : event === "MessageDisplay" ? liveTextHookGroup()
      : TOOL_SCOPED_EVENTS.has(event) ? yacoToolHookGroup(event)
      : yacoHookGroup(event),
  ])));

  if (cleanupDeprecatedHooks(settings, claudeDir)) changed = true;
  if (dropLegacyMultmuxHooks(settings.hooks)) changed = true;

  if (changed) {
    writeProviderConfig(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }
  return true;
}

/** The hooks of the user stay. Returns whether there was one of yaco. Throws when the file is not
 * a valid config. */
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

/** Also removes a file that has only this line. Returns whether the line was there. */
export function removeCodexWarningSetting(path: string, dryRun: boolean): boolean {
  const config = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (!config.startsWith(CODEX_WARNING_SETTING)) return false;
  if (dryRun) return true;
  if (config === CODEX_WARNING_SETTING && !lstatSync(path).isSymbolicLink()) unlinkSync(path);
  else writeProviderConfig(path, config.slice(CODEX_WARNING_SETTING.length));
  return true;
}

/** False as for `ensureClaudeHooks`. */
export function ensureCodexHooks(): boolean {
  const hooksDir = join(userHome(), ".codex");
  const hooksPath = join(hooksDir, "hooks.json");
  const configPath = join(hooksDir, "config.toml");

  const hooks = readHookConfig(hooksPath);
  if (!hooks) return false;

  if (!hooks.hooks || typeof hooks.hooks !== "object" || Array.isArray(hooks.hooks)) {
    hooks.hooks = {};
  }
  // Codex has no async hooks.
  let changed = mergeYacoGroups(hooks.hooks, Object.fromEntries(CODEX_HOOK_EVENTS.map((event) => [
    event,
    TOOL_SCOPED_EVENTS.has(event) ? yacoToolHookGroup(event, false) : yacoHookGroup(event, false),
  ])));
  if (dropLegacyMultmuxHooks(hooks.hooks)) changed = true;

  if (changed) {
    if (!existsSync(hooksDir)) mkdirSync(hooksDir, { recursive: true });
    writeProviderConfig(hooksPath, JSON.stringify(hooks, null, 2) + "\n");
  }

  // Old versions of Codex warn that hooks are unstable.
  if (existsSync(configPath)) {
    const config = readFileSync(configPath, "utf-8");
    if (!config.includes("suppress_unstable_features_warning")) {
      writeProviderConfig(configPath, CODEX_WARNING_SETTING + config);
    }
  } else {
    if (!existsSync(hooksDir)) mkdirSync(hooksDir, { recursive: true });
    writeFileSync(configPath, CODEX_WARNING_SETTING);
  }
  return true;
}

/** False when the provider config cannot take the hooks. */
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
