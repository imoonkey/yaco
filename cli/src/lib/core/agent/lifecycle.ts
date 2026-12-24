/** Agent lifecycle: install the wrapper script and merge provider hook configs.
 *
 *  Hooks are wired directly at the TS entry point — provider configs point
 *  at `yaco agent hook-event <Event>`, which reads stdin JSON and updates the
 *  state file. The only shell artifact is `agent-wrapper.sh`, which has to be
 *  shell so its EXIT trap fires even if the tmux pane dies abruptly (the design
 *  Shell Boundary exception).
 *
 *  The wrapper body is shipped as a real file under `cli/scripts/`; this module
 *  reads it from disk and writes it to `${YACO_HOME}/agent-wrapper.sh` on
 *  install. No embedded shell strings.
 */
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

// Marker comment to identify yaco-managed hook entries.
const HOOK_MARKER = "yaco-agent-hook";

/** The hook entry command: `<absolute-yaco> agent hook-event <Event>`.
 *
 *  Absolute because a hook fires under whatever PATH the provider happens to
 *  have (a tmux server environment, typically stripped). {@link yacoExecutable}
 *  owns which yaco that is; it is not cached here, because `runInstall` sets
 *  `$YACO_BIN_DIR` mid-process precisely so the merge writes the prefix it just
 *  installed into, and a cache is how that gets missed. */
function hookCommand(event: string): string {
  return `${yacoExecutable()} agent hook-event ${event}`;
}

/** Read the agent-wrapper.sh body shipped with this package; INTERNAL when the
 *  install is missing it. A missing packaged asset is a broken install, not a
 *  case to recover from silently. */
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

/** Ensure the runtime wrapper exists under ${YACO_HOME}, refreshed from the
 *  packaged copy. Returns whether it wrote, so `yaco install` can report the
 *  action; a wrapper already matching the packaged copy is a no-op.
 *
 *  The single writer of this file. `yaco install` plants it and every
 *  `yaco agent start` refreshes it (via {@link ensureHooks}), and a second
 *  implementation is how one of those paths keeps the bug the other one fixed.
 *
 *  The write is a rename, not a rewrite, because this file is *executing* while
 *  we replace it. Every live agent session is a `bash agent-wrapper.sh` holding
 *  the inode open at a byte offset — bash reads a script incrementally and seeks
 *  back to just past the command it consumed — and the wrapper does not `exec`,
 *  so that outer shell sits parked at the file's EOF offset for the whole
 *  session. Refilling the same inode (which is what `writeFileSync` on an
 *  existing path does: O_TRUNC) moves the meaning of every offset past the edit,
 *  and the shell resumes parsing mid-token of unrelated text. A rename swaps the
 *  directory entry only: the old inode stays intact for the shells still on it,
 *  and every session started afterwards opens the new one.
 *
 *  The content check above is what kept this rare rather than constant: it
 *  returns early whenever the wrapper did NOT change, so only a real upgrade was
 *  ever exposed. How badly depends on the edit — what the parked shell reads at
 *  its offset afterwards is whatever the new file has there — which is why the
 *  rename is unconditional rather than something the writer reasons about.
 *
 *  Four details the rename depends on. The temp is a *sibling*, because rename()
 *  fails EXDEV across filesystems and $TMPDIR is routinely a different one. It
 *  is created exclusively (`wx`), so the write can never follow a symlink or
 *  truncate a file this process did not make. Its mode is set *before* the
 *  rename, or a session starting in the gap execs a non-executable file. And it
 *  does not survive a failure path — with the one exception `wx` itself names. */
export function ensureAgentWrapperScript(): boolean {
  const path = agentWrapperPath();
  const content = readAgentWrapperScript();
  if (existsSync(path) && readFileSync(path, "utf-8") === content) return false;
  ensureYacoHome();
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: "wx" });
  } catch (e) {
    // The one place EEXIST can mean "not ours": `wx` refused because something
    // was already at that path, so this call never created it and removing it
    // would throw away the file the flag just protected. Any other failure here
    // may still have left our own empty or partial temp behind.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") rmSync(tmp, { force: true });
    throw e;
  }
  try {
    chmodSync(tmp, 0o755);
    renameSync(tmp, path);
  } catch (e) {
    // Past the exclusive create, the temp is ours whatever went wrong — and
    // rename(2) has its own uses for EEXIST, so reading the code here rather
    // than the step would strand a temp on a failure that is not about
    // ownership at all.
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

/** A yaco-managed hook group for a lifecycle event (SessionStart,
 *  UserPromptSubmit, Stop, ...). These groups carry NO `matcher`: ownership is
 *  identified by the hook *command* (see {@link isYacoOwnedGroup}), and an
 *  absent matcher means "match all".
 *
 *  This matters most for SessionStart, whose `matcher` filters on the start
 *  *source* (`startup|resume|clear|compact`). A label there is compiled as a
 *  regex that matches no source, silently disabling the hook — so we leave it
 *  unset. UserPromptSubmit/Stop ignore `matcher` entirely. */
function yacoHookGroup(event: string, async_ = true): Record<string, unknown> {
  return {
    hooks: [makeHookEntry(event, async_)],
  };
}

/** Tool-scoped hooks (PreToolUse, PostToolUse, ...) interpret `matcher` as a
 *  tool-name filter, not a label. Use "*" to match all tools. */
function yacoToolHookGroup(event: string, async_ = true): Record<string, unknown> {
  return {
    matcher: "*",
    hooks: [makeHookEntry(event, async_)],
  };
}

/** Events whose `matcher` field is a content filter (tool name, notification type,
 *  compaction trigger, etc.) rather than a label. These need "*" to match all. */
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

/** Seconds. Claude runs it for each piece of text, also when no Chat looks. */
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

/** What yaco puts at the start of `~/.codex/config.toml`. */
const CODEX_WARNING_SETTING = "suppress_unstable_features_warning = true\n";

/** True if any hook in this group is a yaco-managed entry. Every yaco hook,
 *  whatever executable it names, runs `agent hook-event <Event>`, but for the one that
 *  only appends a line. */
function isYacoHookCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  return isLiveTextCommand(command) || /\bagent\s+hook-event\b/.test(command);
}

/** True if a hook group was authored by yaco. The hook *command* is the
 *  canonical ownership signal (see {@link isYacoHookCommand}).
 *  The legacy `matcher === HOOK_MARKER` check is kept only to recognize — and
 *  thus migrate/overwrite — groups written by older installs that abused the
 *  marker as a matcher (which silently disabled SessionStart). */
function isYacoOwnedGroup(group: any): boolean {
  if (group?.matcher === HOOK_MARKER) return true;
  if (!Array.isArray(group?.hooks)) return false;
  return group.hooks.some((h: any) => isYacoHookCommand(h?.command));
}

// ---------------------------------------------------------------------------
// Startup trust gate: codexHooksAllYacoOwned
//
// Codex shows its hooks-review screen whenever an enabled, unmanaged hook is
// new or changed. YACO may auto-dismiss that screen ONLY when it can account
// for the ENTIRE effective hook set as its own. This is a fail-closed security
// predicate (NOT the substring-based isYacoOwnedGroup migration helper): every
// enabled command-hook handler, across every source, must be the *canonical*
// `<yaco-binary> agent hook-event <Event>` invocation — exactly, not as a
// substring of a larger shell command. Any foreign handler, any unparseable
// source, or any inline hook construct it cannot enumerate ⇒ false (block).
// ---------------------------------------------------------------------------

/** Strict per-handler ownership: the command is EXACTLY the canonical YACO
 *  hook invocation `<yaco-binary> agent hook-event <Event>` for a single event
 *  token. Unlike {@link isYacoHookCommand} (a substring test a foreign command
 *  could embed, e.g. `evil && yaco agent hook-event Stop`), this anchors the
 *  whole command, so nothing extra can ride along. */
function isCanonicalYacoHookCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const prefix = `${yacoExecutable()} agent hook-event `;
  if (!command.startsWith(prefix)) return false;
  return /^[A-Za-z]+$/.test(command.slice(prefix.length));
}

/** Validate a single hook handler. A DISABLED handler never runs, so it is
 *  trusted; any ENABLED handler MUST be a `command` handler whose command is the
 *  exact canonical YACO invocation. Non-command types (e.g. inline JS) ⇒ false. */
function isYacoHandler(h: any): boolean {
  if (h?.enabled === false) return true;
  if (h?.type !== "command") return false;
  return isCanonicalYacoHookCommand(h?.command);
}

/** Validate one hook group's handler list. The group MUST expose a `hooks`
 *  array; any other shape (missing/non-array `hooks`) ⇒ false (fail-closed). */
function groupAllYaco(group: any): boolean {
  if (!Array.isArray(group?.hooks)) return false;
  return group.hooks.every(isYacoHandler);
}

/** Source-specific shape of a Codex hook map. Each source accepts ONLY its own
 *  per-event shape — a value in the wrong shape ⇒ false, never trusted. */
type HookShape = "json" | "toml";

/** Validate one per-event value against its SOURCE shape:
 *   - json: MUST be an array of groups (`Event: group[]`, from hooks.json).
 *   - toml: MUST be the single-group object `{ hooks: handler[] }` that a TOML
 *           parser produces from `[[hooks.<Event>.hooks]]`.
 *  A value in the other (or any unexpected) shape ⇒ false. */
function eventValueAllYaco(value: unknown, shape: HookShape): boolean {
  if (shape === "json") {
    if (!Array.isArray(value)) return false;
    return value.every(groupAllYaco);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return groupAllYaco(value);
}

/** Recursively true if any object in the subtree declares an executable-handler
 *  key (`command` or `hooks`). Proves that Codex's `[hooks.state]` bookkeeping
 *  smuggles no handler. */
function containsHandlerKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsHandlerKeys);
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ("command" in o || "hooks" in o) return true;
    return Object.values(o).some(containsHandlerKeys);
  }
  return false;
}

/** Validate Codex's `[hooks.state]` trusted-hash bookkeeping (config.toml only):
 *  a plain object of trust records (`{"<path>:<event>:n:n": { trusted_hash }}`)
 *  with NO executable-handler structure anywhere. A foreign handler hidden under
 *  `state` (any `command`/`hooks` key) ⇒ false. */
function isTrustStateMap(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return !containsHandlerKeys(value);
}

/** Codex hook events YACO installs — the canonical allowlist of event keys a
 *  trusted Codex hook map may carry. A handler under any other event name is one
 *  YACO never installs ⇒ foreign by definition. */
const CODEX_HOOK_EVENT_SET: ReadonlySet<string> = new Set(CODEX_HOOK_EVENTS);

/** Validate a Codex `hooks` map keyed by event name, against its source shape.
 *  Keys are allowlisted to {@link CODEX_HOOK_EVENTS}: any unknown event name ⇒
 *  false (a hook under an event YACO never installs is foreign). For config.toml
 *  the reserved `state` key is also allowed but VALIDATED as Codex's
 *  trusted-hash bookkeeping (not blindly skipped); hooks.json has no `state`
 *  subtree. Any deviation ⇒ false. */
function hooksMapAllYaco(map: unknown, shape: HookShape): boolean {
  if (map === null || typeof map !== "object" || Array.isArray(map)) return false;
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (shape === "toml" && key === "state") {
      if (!isTrustStateMap(value)) return false;
      continue;
    }
    if (!CODEX_HOOK_EVENT_SET.has(key)) return false; // unknown event ⇒ foreign
    if (!eventValueAllYaco(value, shape)) return false;
  }
  return true;
}

/** Fail-closed enumeration of one `.codex/hooks.json` source. Missing file ⇒
 *  contributes nothing (true). Unparseable JSON ⇒ false (block). */
function codexHooksJsonAllYaco(path: string): boolean {
  if (!existsSync(path)) return true;
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return false;
  }
  if (parsed?.hooks === undefined) return true; // present, but declares no hooks
  return hooksMapAllYaco(parsed.hooks, "json");
}

/** Fail-closed enumeration of inline `[hooks]` tables in one `.codex/config.toml`.
 *  YACO never installs hooks inline (it writes hooks.json), so any inline hook
 *  DEFINITION is operator-authored — the gate applies the SAME strict per-handler
 *  canonical match as hooks.json.
 *
 *  A malformed file makes the parser THROW ⇒ false (block), satisfying "any
 *  unparseable source ⇒ block". The `[hooks.state]`
 *  trusted-hash subtree is validated (must hold only trust records). The
 *  `[features] hooks = true` flag lives under the top-level `features` table, so
 *  it never reaches the `hooks` map. Missing file, or no inline `[hooks]` at all
 *  ⇒ true. Any foreign handler, non-command type, or unexpected shape ⇒ false. */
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
    return false; // malformed TOML ⇒ cannot enumerate ⇒ block
  }
  if (parsed?.hooks === undefined) return true; // no inline hook definitions
  return hooksMapAllYaco(parsed.hooks, "toml");
}

const withParents = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...withParents(dirname(dir))]);

/** Each folder whose `.codex` can give hooks to a session in `sessionPath`: that folder and
 *  its parents, and in a linked worktree also the same folders of the main checkout. Codex
 *  stops at the root of the project; its own setting can move that root, so all count here.
 *  Null when git does not tell the main checkout. */
function codexProjectDirs(sessionPath: string): string[] | null {
  const dirs = withParents(sessionPath);
  const prefix = runGit(["rev-parse", "--show-prefix"], sessionPath);
  if (prefix.status !== 0) return dirs.some((dir) => existsSync(join(dir, ".git"))) ? null : dirs;
  const inMain = join(resolveRepoRoot(sessionPath), prefix.stdout.replace(/\n$/, ""));
  return [...new Set([...dirs, ...withParents(inMain)])];
}

/** Fail-closed startup trust gate for Codex's hooks-review screen.
 *
 *  Enumerates EVERY effective Codex hook source — `.codex/hooks.json` and inline
 *  `[hooks]` in `.codex/config.toml`, in the home and in each folder of
 *  {@link codexProjectDirs} — and returns true only when every enabled command-hook
 *  handler across all of them is the canonical YACO invocation. Any foreign
 *  handler, any unparseable/unreadable source, or any inline construct it cannot
 *  enumerate ⇒ false, so the caller writes `blocked(trust)` and leaves the
 *  screen for a human. Plugin-bundled hooks are not modeled here; YACO never
 *  installs them, and the conservative default already errs toward block. */
export function codexHooksAllYacoOwned(sessionPath: string): boolean {
  const projectDirs = codexProjectDirs(sessionPath);
  return projectDirs !== null && [userHome(), ...projectDirs].every((dir) =>
    codexHooksJsonAllYaco(join(dir, ".codex", "hooks.json")) && codexConfigTomlAllYaco(join(dir, ".codex", "config.toml")));
}

/** Deep-equal a yaco hook group against the target shape so install can
 *  detect drift (stale command from a prior version) and overwrite in place
 *  without disturbing the entry's array position. */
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

/** The groups of one event with exactly one yaco group, `target`, at the place of the
 *  first one, or with none for an event that yaco does not install. A hook of the user
 *  in a yaco group stays, in a group of its own. */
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

/** Give each event its yaco group and no other one. Returns true when `hooks` changed. */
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

/** Replace a provider config by rename, because a running provider reads it. Write in
 *  place where a rename cannot work: a file that is a mount point, or a read-only folder. */
function writeProviderConfig(path: string, body: string): void {
  try {
    replaceFile(path, body);
  } catch (e) {
    if (!["EBUSY", "EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    writeFileSync(path, body);
  }
}

/** Remove deprecated on-stop.sh entries from a settings object and delete the hook file.
 *  Extracted for testability — ensureClaudeHooks delegates to this. */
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

/** Drop legacy multmux shell-hook entries — the `bash ".../hook-v2.sh"` groups
 *  earlier installs left in provider configs (under ~/.multmux or, after the
 *  yaco migration, ~/.yaco). The managed `yaco agent hook-event` form supersedes
 *  them, so a lingering shell hook just fires twice per event. Only groups
 *  carrying such a command are touched; a group emptied by the removal is
 *  dropped, every other group (including unrelated empties) is left in place.
 *  Mutates the `{ event: groups[] }` map; returns true when it changed anything. */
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

/** The provider config at `path`, `{}` when there is none or it is blank. Null when it is not JSON
 *  of the shape `{ hooks: { <Event>: group[] } }`: only its owner can repair it. */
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

/** Merge yaco hooks into ~/.claude/settings.json. Preserves all unrelated entries.
 *  False when that file cannot be read as a config; it then stays as it is. */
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

/** Remove each yaco hook from the config at `path`; the hooks of the user stay. Returns
 *  whether it has any. Throws when the file cannot be read as a config. */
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

/** Remove the line that {@link ensureCodexHooks} puts at the start of config.toml, and a
 *  file that is only this line. Returns whether it is there. */
export function removeCodexWarningSetting(path: string, dryRun: boolean): boolean {
  const config = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (!config.startsWith(CODEX_WARNING_SETTING)) return false;
  if (dryRun) return true;
  if (config === CODEX_WARNING_SETTING && !lstatSync(path).isSymbolicLink()) unlinkSync(path);
  else writeProviderConfig(path, config.slice(CODEX_WARNING_SETTING.length));
  return true;
}

/** Merge yaco hooks into ~/.codex/hooks.json, with the same answer as
 *  {@link ensureClaudeHooks}. */
export function ensureCodexHooks(): boolean {
  const hooksDir = join(userHome(), ".codex");
  const hooksPath = join(hooksDir, "hooks.json");
  const configPath = join(hooksDir, "config.toml");

  const hooks = readHookConfig(hooksPath);
  if (!hooks) return false;

  if (!hooks.hooks || typeof hooks.hooks !== "object" || Array.isArray(hooks.hooks)) {
    hooks.hooks = {};
  }
  // Codex doesn't support async hooks — use sync
  let changed = mergeYacoGroups(hooks.hooks, Object.fromEntries(CODEX_HOOK_EVENTS.map((event) => [
    event,
    TOOL_SCOPED_EVENTS.has(event) ? yacoToolHookGroup(event, false) : yacoHookGroup(event, false),
  ])));
  if (dropLegacyMultmuxHooks(hooks.hooks)) changed = true;

  if (changed) {
    if (!existsSync(hooksDir)) mkdirSync(hooksDir, { recursive: true });
    writeProviderConfig(hooksPath, JSON.stringify(hooks, null, 2) + "\n");
  }

  // Keep old Codex versions quiet when hooks are still treated as unstable.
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

/** Ensure the wrapper script and the provider hook configs are in place.
 *  Provider config mutation is delegated to the adapter (`hooks.install`); the
 *  shared runtime only owns the wrapper. False when the provider config cannot
 *  take the hooks. */
export function ensureHooks(provider: string): boolean {
  ensureAgentWrapperScript();
  const hooks = getProvider(provider).hooks;
  if (!hooks || hooks.install()) return true;
  console.error(`Warning: ${hooks.configPath()} is not a valid hook config — yaco hooks not installed`);
  return false;
}

/** Wrap a command string so it runs inside the exit-trap wrapper. The absolute
 *  yaco binary the wrapper's crash path needs (`YACO_BIN`) is propagated into the
 *  tmux session env by `createSession`, not baked into this command — a leading
 *  `VAR=val` token would be exec'd by tmux as a (non-existent) program. */
export function buildWrappedCommand(handle: string, createdAt: string, command: string): string {
  return `bash ${shellEscape(agentWrapperPath())} "${handle}" "${createdAt}" ${command}`;
}

export {
  HOOK_MARKER,
  CLAUDE_HOOK_EVENTS,
  hookCommand,
};
