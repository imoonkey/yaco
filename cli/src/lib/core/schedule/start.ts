/** Starts the session of a run through `yaco agent start`. */

import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { yacoExecutable } from "../../../package-root.ts";
import { resolveName, type SessionState } from "../agent/model.ts";
import { listStateHandles, readState } from "../agent/session-state.ts";
import { hasSession } from "../agent/tmux.ts";

const POLL_MS = 200;
const TIMEOUT_MS = 10_000;

/** Start a session with the name `name`, or `name-2`, … when it is taken. It returns when
 *  the terminal is there; `agent start` goes on alone, also after this process ends, so its
 *  errors go to a file and not to a pipe. */
export async function startSession(provider: string, name: string, cwd: string, prompt: string): Promise<SessionState> {
  const handles = listStateHandles();
  const handle = resolveName(name, (taken) => handles.includes(taken) || hasSession(taken));
  // The user made the schedule: the session has no parent, also when an agent runs this.
  const { YACO_AGENT_HANDLE: _, ...env } = process.env;
  const dir = mkdtempSync(join(tmpdir(), "yaco-schedule-"));
  const errorFile = join(dir, "stderr");
  const stderr = openSync(errorFile, "w", 0o600);
  try {
    const child = spawn(yacoExecutable(), ["agent", "start", provider, "--json", prompt, "-n", handle], {
      cwd,
      detached: true,
      stdio: ["ignore", "ignore", stderr],
      env: { ...env, YACO_AGENT_SPAWNED_BY: "user:web" },
    });
    let spawnError: Error | undefined;
    child.on("error", (err) => { spawnError = err; });
    child.unref();

    const deadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode) throw new Error(errorOf(readFileSync(errorFile, "utf-8")) || `yaco agent start exit ${child.exitCode}`);
      const state = readState(handle);
      if (state && state.pid > 0) return state;
      await sleep(POLL_MS);
    }
    throw new Error("timeout: the session has no process");
  } finally {
    closeSync(stderr);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The message in the `{ok:false,error}` line of a `--json` command, or the whole text. */
function errorOf(stderr: string): string {
  const text = stderr.trim();
  try {
    return (JSON.parse(text.split("\n").at(-1) ?? "") as { error: { message: string } }).error.message;
  } catch {
    return text;
  }
}
