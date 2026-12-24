/** Starts the session of a run through `yaco agent start`. */

import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { yacoExecutable } from "../../../package-root.ts";
import { resolveName, type SessionState } from "../agent/model.ts";
import { followSession, listStateHandles, readState } from "../agent/session-state.ts";
import { hasSession } from "../agent/tmux.ts";

const POLL_MS = 200;
const TIMEOUT_MS = 10_000;

/** Start a session with the name `name`, or `name-2`, … when it is taken. It returns when
 *  the terminal is there; `agent start` goes on alone, also after this process ends, so its
 *  errors go to a file and not to a pipe. */
export async function startSession(
  provider: string, name: string, cwd: string, prompt: string, timeoutMs = TIMEOUT_MS,
): Promise<SessionState> {
  const handles = listStateHandles();
  const handle = resolveName(name, (taken) => handles.includes(taken) || hasSession(taken));
  // The user made the schedule: the session has no parent, also when an agent runs this.
  const { YACO_AGENT_HANDLE: _, ...env } = process.env;
  const dir = mkdtempSync(join(tmpdir(), "yaco-schedule-"));
  const errorFile = join(dir, "stderr");
  const stderr = openSync(errorFile, "w", 0o600);
  try {
    const child = spawn(yacoExecutable(), ["agent", "start", provider, prompt, "-n", handle, "--json"], {
      cwd,
      detached: true,
      stdio: ["ignore", "ignore", stderr],
      env: { ...env, YACO_AGENT_SPAWNED_BY: "user:web" },
    });
    let spawnError: Error | undefined;
    child.on("error", (err) => { spawnError = err; });
    child.unref();

    const deadline = Date.now() + timeoutMs;
    let state: SessionState | null = null;
    while (true) {
      if (spawnError) throw spawnError;
      const failed = child.exitCode || child.signalCode;
      if (failed) throw new Error(errorOf(readFileSync(errorFile, "utf-8")) || `yaco agent start ended with ${failed}`);
      state = state ? followSession(state) : readState(handle); // It can get a new name at once.
      if (state && state.pid > 0) return state;
      if (Date.now() >= deadline) break;
      await sleep(POLL_MS);
    }
    // A session that is there can still get to work, so it is the session of this run. With
    // none, stop the start: a late session would be in no run.
    if (state) return state;
    process.kill(-child.pid!, "SIGTERM");
    throw new Error("timeout: the session did not start");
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
