/** An agent asks the user and works on. There is no command that answers: only the page does. */

import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { asksDir } from "../../lib/core/paths/yaco-home.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ASK_ID, askFile, closeAsk, readAsks, type Ask, type AskOption } from "../../lib/core/agent/asks.ts";
import { PENDING_SESSION_ID } from "../../lib/core/agent/model.ts";
import { writePrivateJson } from "../../lib/core/replace-file.ts";
import { listStateHandles, readState, resolveRenamedHandle } from "../../lib/core/agent/session-state.ts";
import { callingAgent, type CallingAgent } from "../../lib/core/agent/whoami.ts";

export const ASK_USAGE = `yaco agent ask <id> "<question>" --option "<your advice>" --option "<other>" --else "<what you do with no answer>"
                                                (you, the agent, ask the user in the bell and work on. The same id
                                                 replaces the question. Up to 3 options, each an action that you do at
                                                 once; none: the user writes. --final-option: it cannot be taken back)
  yaco agent ask <id> --close                   (it is decided, or not needed any more)
  yaco agent ask                                (your open questions)`;

const MAX_OPEN = 5;
const MAX_OPTIONS = 3;
const MAX_CHARS = { question: 200, option: 40, else: 120 };
/** The user must see all of what the agent gets back. */
const HIDDEN_CHARACTER = /(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const usage = (message: string) => new CliError(ErrCode.USAGE, message);

function text(name: keyof typeof MAX_CHARS, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) throw usage(`${name}: a text is missing\n${ASK_USAGE}`);
  if (HIDDEN_CHARACTER.test(trimmed)) throw usage(`${name}: one line, with no hidden characters`);
  if (trimmed.length > MAX_CHARS[name]) throw usage(`${name}: at most ${MAX_CHARS[name]} characters`);
  return trimmed;
}

type Request = { id: string } & ({ close: true } | Pick<Ask, "question" | "options" | "otherwise">);

/** Null: only show what is open. */
export function parseAsk(argv: readonly string[]): Request | null {
  const words: string[] = [];
  const options: AskOption[] = [];
  let otherwise: string | undefined;
  let close = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--close") close = true;
    else if (arg === "--else") otherwise = text("else", argv[++i]);
    else if (arg === "--option") options.push({ label: text("option", argv[++i]) });
    else if (arg === "--final-option") options.push({ label: `${text("option", argv[++i])}, final`, final: true });
    else if (arg.startsWith("--")) throw usage(`unknown flag ${arg}\n${ASK_USAGE}`);
    else words.push(arg);
  }
  const [id, question, ...more] = words;
  if (argv.length === 0) return null;
  if (!id || !ASK_ID.test(id)) throw usage("id: small letters, digits and -, at most 40");
  if (more.length > 0) throw usage(`put the question in quotes\n${ASK_USAGE}`);
  if (close) {
    if (question !== undefined || options.length > 0 || otherwise !== undefined) throw usage(ASK_USAGE);
    return { id, close };
  }
  if (options.length > MAX_OPTIONS) throw usage(`at most ${MAX_OPTIONS} options`);
  if (new Set(options.map(({ label }) => label)).size !== options.length) throw usage("two options are the same");
  return { id, question: text("question", question), options, otherwise: text("else", otherwise) };
}

function ownConversation(from: CallingAgent | null): string {
  const state = from === null || from === "unknown" ? null : readState(from.handle);
  if (!state) throw new CliError(ErrCode.CONFLICT, "only an agent in a session of yaco can ask the user");
  if (state.spawnedBy === "agent") {
    throw new CliError(ErrCode.CONFLICT, `ask the agent that started you: yaco agent send ${state.parentSession ?? "<parent>"} "…"`);
  }
  if (state.sessionId === PENDING_SESSION_ID) throw new CliError(ErrCode.CONFLICT, "the session has no conversation yet");
  return state.sessionId;
}

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const ASK_FILE = /^([A-Za-z0-9-]+)\.[a-z0-9-]+\.json(\.\d+\.tmp)?$/;

/** By the age of the file, so that a damaged one goes too. A conversation that a session has keeps its
 * own, so nothing goes when a session cannot be read. */
async function deleteOld(): Promise<void> {
  const states = listStateHandles().map((handle) => readState(handle) ?? readState(resolveRenamedHandle(handle)));
  if (states.length === 0 || states.includes(null)) return;
  const held = new Set(states.map((state) => state!.sessionId));
  for (const file of await readdir(asksDir())) {
    const sessionId = ASK_FILE.exec(file)?.[1];
    if (!sessionId || held.has(sessionId)) continue;
    const path = join(asksDir(), file);
    try {
      if (Date.now() - (await stat(path)).mtimeMs < KEPT_MS) continue;
      await rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[asks] cannot delete ${path}:`, error);
    }
  }
}

/** Each call gives the open questions back, so an agent sees one that it forgot. */
export async function ask(argv: readonly string[], from: CallingAgent | null = callingAgent()): Promise<Ask[]> {
  const request = parseAsk(argv);
  const sessionId = ownConversation(from);
  if (request && "close" in request) await closeAsk(sessionId, request.id);
  else if (request) {
    if ((await readAsks(sessionId)).filter(({ id }) => id !== request.id).length >= MAX_OPEN) {
      throw new CliError(ErrCode.CONFLICT, `${MAX_OPEN} questions are open: close one, or decide it yourself`);
    }
    const filed: Ask = { ...request, sessionId, at: new Date().toISOString() };
    writePrivateJson(askFile(sessionId, request.id), filed);
    await deleteOld();
  }
  return readAsks(sessionId, (path, reason) => console.warn(`[asks] skipped ${path}: ${reason}`));
}

export const renderAsks = (open: readonly Ask[]): string =>
  open.length === 0 ? "no open questions\n" : `open:\n${open.map(({ id, question }) => `  ${id}  ${question}\n`).join("")}`;
