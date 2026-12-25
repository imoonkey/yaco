/** Claude has an inbox for messages of other sessions: such a message needs no input box, so it
 * meets no draft and no dialog. -> See: `doc/main/cli/providers.md#the-inbox-of-claude` */

import { existsSync, readFileSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getYacoHome } from "../paths/yaco-home.ts";
import { isOwnerAlive } from "../task/lock.ts";
import type { SessionState } from "./model.ts";
import { claudeChatLog } from "./providers/claude-chat-log.ts";
import { readLines } from "./providers/output.ts";
import { userHome } from "./providers/provider-home.ts";

/** Shorter than the wait of other senders for the send lock. */
const RECEIPT_WAIT_MS = 2000;
const RECEIPT_POLL_MS = 50;

const SETTINGS = ["--settings", JSON.stringify({ crossSessionInbound: "accept" })];

/** Opt-in, because the setting lets each Claude session of the user write to this one unasked.
 * Null also when the user gives settings: which of two flags wins is not documented. */
export function inboxArgs(provider: string, args: readonly string[]): readonly string[] | null {
  const isWanted = provider === "claude" && process.env["YACO_AGENT_INBOX"] === "1";
  return isWanted && !args.some((arg) => arg === "--settings" || arg.startsWith("--settings=")) ? SETTINGS : null;
}

interface Address {
  socket: string;
  sessionId: string;
}

/** Null for a session that did not start with it, one in the background, and one that ended. */
function addressOf({ inbox, pid }: SessionState): Address | null {
  if (!inbox || pid <= 0 || existsSync(join(getYacoHome(), "inbox-off"))) return null;
  try {
    const record = JSON.parse(readFileSync(join(userHome(), ".claude", "sessions", `${pid}.json`), "utf-8"));
    const { messagingSocketPath: socket, sessionId, procStart, parkedJobId } = record;
    if (typeof socket !== "string" || typeof sessionId !== "string" || parkedJobId) return null;
    // Another process can have the number now.
    if (isOwnerAlive({ pid, processStart: procStart }) === false) return null;
    return { socket, sessionId };
  } catch {
    return null;
  }
}

function open(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const socket = connect(path, () => resolve(socket));
    socket.on("error", () => resolve(null));
  });
}

const sizeOf = (path: string | null): number => (path && statSync(path, { throwIfNoEntry: false })?.size) || 0;

async function isQueued(path: string | null, from: number, text: string): Promise<boolean> {
  if (!path || sizeOf(path) <= from) return false;
  for await (const line of readLines(path, from)) {
    if (!line.includes('"queue-operation"')) continue;
    try {
      const { type, operation, content } = JSON.parse(line);
      if (type === "queue-operation" && operation === "enqueue" && content === text) return true;
    } catch { /* The last line is still being written. */ }
  }
  return false;
}

export interface Inbox {
  /** False when the log of the session does not show the message: it was written, so a second try
   * could make a duplicate. */
  deliver(text: string): Promise<boolean>;
}

/** Null when the message must go another way. Nothing is written yet. */
export async function openInbox(state: SessionState): Promise<Inbox | null> {
  const address = addressOf(state);
  const socket = address && await open(address.socket);
  if (!address || !socket) return null;
  // The first message of a session makes its log.
  const logPath = () => claudeChatLog({ ...state, sessionId: address.sessionId });
  return {
    async deliver(text) {
      const from = sizeOf(logPath());
      socket.end(`${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
      try {
        for (const end = Date.now() + RECEIPT_WAIT_MS; Date.now() < end;) {
          if (await isQueued(logPath(), from, text)) return true;
          await sleep(RECEIPT_POLL_MS);
        }
        return false;
      } finally {
        socket.destroy(); // A Claude that hangs would keep this process alive.
      }
    },
  };
}
