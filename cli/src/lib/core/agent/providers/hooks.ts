import { existsSync } from "fs";
import { isAbsolute, join } from "path";
import { ensureClaudeHooks, ensureCodexHooks, readHookConfig } from "../lifecycle.ts";
import { userHome } from "./provider-home.ts";
import type { HookState, ProviderHooks } from "./types.ts";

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

export function claudeHooks(): ProviderHooks {
  const configPath = (): string => join(userHome(), ".claude", "settings.json");
  return {
    configPath,
    install: ensureClaudeHooks,
    state: () => hookState(configPath()),
  };
}

export function codexHooks(): ProviderHooks {
  const configPath = (): string => join(userHome(), ".codex", "hooks.json");
  return {
    configPath,
    install: ensureCodexHooks,
    state: () => hookState(configPath()),
  };
}
