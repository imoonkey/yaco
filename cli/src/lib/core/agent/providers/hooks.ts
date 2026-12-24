/** Shared hook-capability helpers. Hook config mutation is delegated to the
 *  existing lifecycle installers; this module exposes per-provider hook
 *  metadata (events, config path, install, probe) for the registry. */

import { existsSync } from "fs";
import { homedir } from "os";
import { isAbsolute, join } from "path";
import { ensureClaudeHooks, ensureCodexHooks, readHookConfig } from "../lifecycle.ts";
import type { HookState, ProviderHookEvent, ProviderHooks } from "./types.ts";

/** Honor $HOME at call time so hook paths track test home overrides. */
function userHome(): string {
  const env = process.env["HOME"];
  return env && env.length > 0 ? env : homedir();
}

/** A YACO-managed hook entry runs `<yaco> agent hook-event <Event>`. */
function hookState(configPath: string): HookState {
  const config = readHookConfig(configPath);
  if (!config) return { kind: "broken", reason: `${configPath} is not a valid hook config — repair it, then run \`yaco install\`` };
  const executables = Object.values<any[]>(config.hooks ?? {})
    .flat()
    .flatMap((group) => group?.hooks ?? [])
    .flatMap((hook) => /([^\s"]+)"? agent hook-event\b/.exec(hook?.command)?.[1] ?? []);
  if (executables.length === 0) return { kind: "missing" };
  const gone = executables.find((path) => isAbsolute(path) && !existsSync(path));
  if (gone) return { kind: "broken", reason: `${configPath} runs ${gone}, which does not exist — run \`yaco install\`` };
  return { kind: "installed" };
}

/** Hook events Claude's adapter installs. */
export const CLAUDE_HOOK_EVENTS: readonly ProviderHookEvent[] = [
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
];

/** Hook events Codex's adapter installs. */
export const CODEX_HOOK_EVENTS: readonly ProviderHookEvent[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "PreCompact",
  "PostCompact",
  "Stop",
];

export function claudeHooks(): ProviderHooks {
  const configPath = (): string => join(userHome(), ".claude", "settings.json");
  return {
    events: CLAUDE_HOOK_EVENTS,
    configPath,
    install: ensureClaudeHooks,
    state: () => hookState(configPath()),
  };
}

export function codexHooks(): ProviderHooks {
  const configPath = (): string => join(userHome(), ".codex", "hooks.json");
  return {
    events: CODEX_HOOK_EVENTS,
    configPath,
    install: ensureCodexHooks,
    state: () => hookState(configPath()),
  };
}
