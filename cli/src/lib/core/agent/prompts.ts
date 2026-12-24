/** What an agent asks the user, as its hooks told it: one small file for each agent of a
 *  session. The state file only says that something is open.
 *
 *  Pure types and the async reads. Exported: the app server reads them in process.
 *  -> See: `doc/main/cli/prompts.md`. */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promptsDir } from "../paths/yaco-home.ts";

/** Tools that pause the agent on a user question: Claude, then Codex. */
export const QUESTION_TOOLS = new Set(["AskUserQuestion", "request_user_input"]);

/** The question tool of Codex that does not pause it: no dialog opens, and any message of
 *  the user is the answer. */
export const ASYNC_QUESTION_TOOL = "request_user_input_async";

export interface PromptRecord {
  /** Random; names this one dialog. */
  id: string;
  /** `createdAt` of the session state: a record of an earlier session is ignored. */
  session: string;
  at: string;
  tool: string;
  /** The input of the call; absent when it was too large to keep. */
  input?: unknown;
  cwd: string;
  /** The call, or its hash when it is long. It pairs a PermissionRequest, which has no id, with its PreToolUse. */
  call: string;
  toolUseId?: string;
  /** False until the provider asks. */
  open: boolean;
  /** It is not certain what the screen shows, or the input is too large to compare. */
  terminalOnly?: true;
  /** Its PermissionRequest came before its PreToolUse, which can still come. */
  early?: true;
  /** Subagents only. */
  agentType?: string;
}

/** One answer for each question: the chosen options by index, and the text of the user. */
export interface QuestionAnswer {
  options: number[];
  text?: string;
}

/** What the user said: to a question, or to a permission request. */
export type PromptReply = { answers: QuestionAnswer[] } | { decision: "allow" | "deny" };

/** What became of an answer from Chat. `unknown`: the last key can have gone out.
 *  `partial`: some keys went out, but not the last one. */
export type PromptResult = PromptReply & {
  id: string;
  state: "confirmed" | "unknown" | "partial";
};

/** What a tool call wants to do. */
export type PromptPermission =
  | { kind: "command"; command: string; description?: string; background?: true; timeoutMs?: number }
  | { kind: "write"; path: string; content: string }
  | { kind: "edit"; path: string; before: string; after: string };

export interface PromptQuestion {
  header: string;
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export const RESULTS_FILE = "_results.json";
/** More files than this are not read: it is then not known what is open. */
export const MAX_PROMPT_FILES = 32;

/** Beside the session states, also when an override moves those. */
export function promptsRoot(): string {
  const override = process.env["YACO_AGENT_SESSIONS_DIR"];
  return override ? join(override, "prompts") : promptsDir();
}

export const promptDir = (handle: string): string => join(promptsRoot(), handle);

/** A record, and the subagent that its file is named after. */
export type OpenPrompt = PromptRecord & { agentId?: string };

/** The open records of a session, oldest first. */
export interface OpenPrompts {
  open: OpenPrompt[];
  /** False when a file cannot be read, or there are too many. */
  complete: boolean;
}

export const recordFiles = (names: string[]): string[] =>
  names.filter((name) => name.endsWith(".json") && name !== RESULTS_FILE);

/** `raw` is null for a file that is gone. */
export interface PromptFile { file: string; raw: string | null }

function readRecord({ file, raw }: PromptFile): OpenPrompt | null {
  const record = parseRecord(raw!);
  // The names of the other files start with `_`.
  return record?.agentType && !file.startsWith("_") ? { ...record, agentId: file.slice(0, -".json".length) } : record;
}

export function openPrompts(files: PromptFile[], session: string): OpenPrompts {
  const records = files.filter(({ raw }) => raw !== null).map(readRecord);
  return {
    open: records
      .filter((record) => record !== null && record.open && record.session === session)
      .map((record) => record!)
      .sort((a, b) => a.at.localeCompare(b.at)),
    complete: !records.includes(null),
  };
}

/** Null for what is not a record. */
export function parseRecord(raw: string): PromptRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<PromptRecord> | null;
    const strings = [value?.id, value?.session, value?.at, value?.tool, value?.cwd, value?.call];
    return strings.every((field) => typeof field === "string") && typeof value!.open === "boolean"
      ? (value as PromptRecord)
      : null;
  } catch {
    return null;
  }
}

export function parseResults(raw: string): PromptResult[] {
  const value = JSON.parse(raw) as unknown;
  if (!Array.isArray(value)) throw new Error("the results of the answers are not a list");
  return value as PromptResult[];
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Null when the file is gone: a hook can delete it at any time. */
async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export async function readOpenPrompts(handle: string, session: string): Promise<OpenPrompts> {
  const dir = promptDir(handle);
  try {
    const files = recordFiles(await readdir(dir));
    if (files.length > MAX_PROMPT_FILES) return { open: [], complete: false };
    return openPrompts(await Promise.all(files.map(async (file) => ({ file, raw: await readIfPresent(join(dir, file)) }))), session);
  } catch (error) {
    return { open: [], complete: isMissing(error) };
  }
}

export async function readPromptResults(handle: string): Promise<PromptResult[]> {
  const raw = await readIfPresent(join(promptDir(handle), RESULTS_FILE));
  return raw === null ? [] : parseResults(raw);
}

/** The questions in the input of a question tool, or null when they have a shape that is
 *  not known: such a dialog is answered in Terminal. */
export function questionsOf(input: unknown): PromptQuestion[] | null {
  const list = (input as { questions?: unknown } | null | undefined)?.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const questions = list.map(parseQuestion);
  return questions.every((question) => question !== null) ? questions : null;
}

function parseQuestion(value: unknown): PromptQuestion | null {
  const { header, question, options, multiSelect = false } = (value ?? {}) as Record<string, unknown>;
  if (typeof header !== "string" || typeof question !== "string" || typeof multiSelect !== "boolean") return null;
  if (!Array.isArray(options) || options.length === 0) return null;
  const parsed = (options as unknown[]).map((option) => {
    const { label, description = "" } = (option ?? {}) as Record<string, unknown>;
    return typeof label === "string" && typeof description === "string" ? { label, description } : null;
  });
  return parsed.every((option) => option !== null) ? { header, question, options: parsed, multiSelect } : null;
}
