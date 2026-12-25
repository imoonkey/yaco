/** The questions that an agent has open for the user while it works on. One file for each, by the
 * conversation, so they are there again after a restore. -> See: `doc/main/cli/asks.md` */

import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { asksDir } from "../paths/yaco-home.ts";

export interface AskOption {
  /** What the button shows is what the agent gets. */
  label: string;
  final?: true;
}

export interface Ask {
  sessionId: string;
  id: string;
  at: string;
  question: string;
  options: AskOption[];
  /** What the agent does with no answer. */
  otherwise: string;
}

const quoteOf = (question: string): string => `> ${question}`;

/** Its quote tells which question the answer is for. */
export const answerStart = ({ question }: Pick<Ask, "question">): string => `${quoteOf(question)}\nMy answer: `;

export const ASK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;

export const askFile = (sessionId: string, id: string): string => {
  if (!SESSION_ID.test(sessionId) || !ASK_ID.test(id)) throw new Error("invalid question");
  return join(asksDir(), `${sessionId}.${id}.json`);
};

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function parseAsk(raw: string): Ask | null {
  try {
    const { sessionId, id, at, question, options, otherwise } = JSON.parse(raw) as Partial<Record<keyof Ask, unknown>>;
    if (![sessionId, id, at, question, otherwise].every(isText) || Number.isNaN(Date.parse(at as string))) return null;
    if (!Array.isArray(options) || !options.every((option) => isText((option as AskOption | null)?.label))) return null;
    return { sessionId, id, at, question, otherwise, options: (options as AskOption[]).map(({ label, final }) => ({ label, ...(final && { final }) })) } as Ask;
  } catch {
    return null;
  }
}

/** An answer or a close can take a file, or the folder can be new. */
const ifPresent = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

async function readAsk(path: string): Promise<Ask | null> {
  const raw = await ifPresent(readFile(path, "utf-8"));
  return raw === null ? null : parseAsk(raw);
}

type OnSkip = (path: string, reason: unknown) => void;

/** One damaged file must not hide the others. */
async function readOrSkip(path: string, onSkip: OnSkip): Promise<Ask | null> {
  let reason: unknown = "damaged";
  try {
    const raw = await ifPresent(readFile(path, "utf-8"));
    const ask = raw === null ? null : parseAsk(raw);
    if (raw === null || ask) return ask;
  } catch (error) {
    reason = (error as NodeJS.ErrnoException).code ?? error;
  }
  onSkip(path, reason);
  return null;
}

/** Of one conversation or of all, the oldest first. */
export async function readAsks(sessionId?: string, onSkip: OnSkip = () => {}): Promise<Ask[]> {
  const files = (await ifPresent(readdir(asksDir())) ?? [])
    .filter((file) => file.endsWith(".json") && (sessionId === undefined || file.startsWith(`${sessionId}.`)));
  const asks = await Promise.all(files.map((file) => readOrSkip(join(asksDir(), file), onSkip)));
  return asks.filter((ask) => ask !== null).sort((a, b) => a.at.localeCompare(b.at));
}

/** With `at`, only that version: the agent can have put another question under the same id. Without it a
 * damaged one goes too. */
export async function closeAsk(sessionId: string, id: string, at?: string): Promise<boolean> {
  const path = askFile(sessionId, id);
  if (at !== undefined && (await readAsk(path))?.at !== at) return false;
  return (await ifPresent(rm(path))) !== null;
}

/** The answer to a question ends at the quote of the next one. */
function answers(lines: string[], { question }: Ask, quotes: Set<string>): boolean {
  const start = lines.indexOf(quoteOf(question)) + 1;
  if (start === 0) return false;
  const next = lines.findIndex((line, i) => i >= start && quotes.has(line));
  return lines.slice(start, next === -1 ? undefined : next).join("\n").replace(/^My answer:/, "").trim() !== "";
}

export async function closeAnswered(sessionId: string, prompt: string): Promise<void> {
  const open = await readAsks(sessionId);
  const quotes = new Set(open.map(({ question }) => quoteOf(question)));
  const lines = prompt.replace(/\r\n?/g, "\n").split("\n");
  for (const ask of open) {
    if (answers(lines, ask, quotes)) await closeAsk(sessionId, ask.id, ask.at);
  }
}
