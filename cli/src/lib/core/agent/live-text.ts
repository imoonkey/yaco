/** The hook writes only when the file is there: a reader makes it, keeps it while someone looks,
 * and drops it. -> See: `doc/main/cli/state-contract.md#live-text` */

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { liveTextDir } from "../paths/yaco-home.ts";
import type { SessionState } from "./model.ts";

/** Writes `<seconds>\t<payload>`. A shell command, so no script must be installed. It must not
 * print or fail, because Claude would show that. The id is a file name, so it has no dot and no
 * slash. The first words do nothing: an install finds its command by them. */
const LIVE_TEXT_MARK = ": yaco live text;";
export const LIVE_TEXT_COMMAND = [
  ": yaco live text",
  'f="${YACO_HOME:-$HOME/.yaco}/live-text/$CLAUDE_CODE_SESSION_ID.jsonl"',
  '[ -f "$f" ] || exit 0',
  'case "$CLAUDE_CODE_SESSION_ID" in ""|*[!A-Za-z0-9-]*) exit 0;; esac',
  "umask 077",
  `{ t=$(date +%s) && p=$(cat) && printf '%s\\t%s\\n' "$t" "$p" >> "$f"; } 2>/dev/null`,
  "exit 0",
].join("; ");
export const isLiveTextCommand = (command: string): boolean => command.startsWith(LIVE_TEXT_MARK);

export interface LiveText {
  id: string;
  startedAt: string;
  text: string;
  /** The message is complete. */
  final: boolean;
}

/** About 1000 pieces. A larger file is made again, and the message in it has no preview. */
const MAX_BYTES = 1024 * 1024;
const SESSION_ID = /^[A-Za-z0-9-]+$/;

/** Null for a session that has no such hook. */
export const liveTextFile = ({ provider, sessionId }: SessionState): string | null =>
  provider === "claude" && SESSION_ID.test(sessionId) ? join(liveTextDir(), `${sessionId}.jsonl`) : null;

/** The hook writes from now on. */
export async function openLiveText(path: string): Promise<void> {
  const size = await stat(path).then((file) => file.size, () => 0);
  if (size > MAX_BYTES) await dropLiveText(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, "", { flag: "a", mode: 0o600 });
}

export const dropLiveText = (path: string): Promise<void> => rm(path, { force: true });

/** For a start: a reader that crashed left its files, and the hooks still fill them. */
export async function dropAllLiveText(): Promise<void> {
  const files = await readdir(liveTextDir()).catch(missingAs([]));
  await Promise.all(files.map((file) => dropLiveText(join(liveTextDir(), file))));
}

const missingAs = <T>(value: T) => (error: unknown): T => {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return value;
  throw error;
};

interface Piece {
  session_id: string;
  prompt_id: string;
  message_id: string;
  index: number;
  final: boolean;
  delta: string;
  agent_id?: string;
}

function parsePiece(payload: string): Piece | null {
  try {
    const piece = JSON.parse(payload) as Partial<Piece> | null;
    const valid = typeof piece?.message_id === "string" && typeof piece.index === "number" && typeof piece.delta === "string";
    return valid ? (piece as Piece) : null;
  } catch {
    return null; // Two long lines at the same time can mix.
  }
}

/** Only as far as its text has no gap. */
export async function readLiveText(state: SessionState, turn: string): Promise<LiveText | undefined> {
  const path = liveTextFile(state);
  if (!path) return undefined;
  const messages = new Map<string, { at: string; piece: Piece }[]>();
  for (const line of (await readFile(path, "utf-8").catch(missingAs(""))).split("\n")) {
    if (!line.includes(turn)) continue;
    const [, at, payload] = /^(\d{10})\t(.*)$/s.exec(line) ?? [];
    const piece = parsePiece(payload ?? "");
    if (!at || piece?.prompt_id !== turn || piece.session_id !== state.sessionId || piece.agent_id) continue;
    const pieces = messages.get(piece.message_id) ?? [];
    messages.set(piece.message_id, pieces);
    // Claude runs the hooks of one message at the same time, so the lines have no order.
    pieces[piece.index] = { at, piece };
  }
  const [id, pieces = []] = [...messages].at(-1) ?? [];
  const joined: typeof pieces = [];
  for (let next = pieces[0]; next; next = pieces[joined.length]) joined.push(next);
  if (!id || !joined[0]) return undefined;
  return {
    id,
    startedAt: new Date(Number(joined[0].at) * 1000).toISOString(),
    text: joined.map(({ piece }) => piece.delta).join(""),
    final: joined.at(-1)!.piece.final === true,
  };
}
