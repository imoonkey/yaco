import { homedir } from "node:os";
import { join } from "node:path";

export function getYacoHome(): string {
  const env = process.env["YACO_HOME"];
  if (env && env.length > 0) return env;
  return join(homedir(), ".yaco");
}

export function projectsFile(): string {
  return join(getYacoHome(), "projects.json");
}

export function sessionsDir(): string {
  return join(getYacoHome(), "sessions");
}

export function runningDir(): string {
  return join(getYacoHome(), "running");
}

/** What Claude writes now, one file for each session that a Chat shows. */
export function liveTextDir(): string {
  return join(getYacoHome(), "live-text");
}

export function promptsDir(): string {
  return join(getYacoHome(), "prompts");
}

export function originsDir(): string {
  return join(getYacoHome(), "agent", "origins");
}

export function uiStateDir(): string {
  return join(getYacoHome(), "ui-state");
}

/** Has the VAPID private key. */
export function webPushFile(): string {
  return join(getYacoHome(), "web-push.json");
}

export function shellSessionsDir(): string {
  return join(getYacoHome(), "shell-sessions");
}

/** Images of chat messages, kept for a day. */
export function uploadsDir(): string {
  return join(getYacoHome(), "uploads");
}

export function schedulesFile(): string {
  return join(getYacoHome(), "schedules.json");
}

export function scheduleRunsDir(): string {
  return join(getYacoHome(), "schedule-runs");
}

/** One file for each provider: probes at the same time then never write the same file. */
export function usageCacheFile(provider: string, account?: string): string {
  return join(getYacoHome(), "cache", account === undefined ? `usage-${provider}.json` : `usage-${provider}@${account}.json`);
}

export function channelsDir(): string {
  return join(getYacoHome(), "channels");
}

export function channelScopeDir(scope: string): string {
  return join(channelsDir(), scope);
}

export function projectEventsFile(projectId: string): string {
  return join(getYacoHome(), "projects", projectId, "events.jsonl");
}

export function agentWrapperPath(): string {
  return join(getYacoHome(), "agent-wrapper.sh");
}
