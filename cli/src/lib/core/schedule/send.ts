/** The prompt of a schedule in a session that lives. */

import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";

import { yacoExecutable } from "../../../package-root.ts";
import { isSlashCommand, markAgentMessage } from "../agent/agent-message.ts";
import { isResolvedSessionId, SCHEDULE_SENDER, type SessionState } from "../agent/model.ts";
import { errorOf } from "./start.ts";

/** A wait for the send lock (30 s), the paste and the Enter. */
const TIMEOUT_MS = 50_000;

export const scheduledText = (prompt: string): string =>
  isSlashCommand(prompt) ? prompt : markAgentMessage({ from: SCHEDULE_SENDER, text: prompt });

/** Null when the session took it, else the reason. */
export async function sendScheduled({ handle, sessionId }: SessionState, prompt: string): Promise<string | null> {
  const conversation = isResolvedSessionId(sessionId) ? ["--conversation", sessionId] : [];
  const child = spawn(yacoExecutable(), ["agent", "send", handle, "--scheduled", ...conversation, "--stdin", "--json"], {
    stdio: ["pipe", "ignore", "pipe"],
    timeout: TIMEOUT_MS,
  });
  const closed = new Promise<number | string>((done, fail) => {
    child.on("error", fail);
    child.on("close", (code, signal) => done(code ?? signal!));
  });
  child.stdin.on("error", () => {}); // It can refuse before it reads.
  child.stdin.end(prompt);
  const [end, stderr] = await Promise.all([closed, text(child.stderr)]);
  return end === 0 ? null : errorOf(stderr) || `yaco agent send ended with ${end}`;
}
