/** -> See: `doc/main/cli/prompts.md` */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promptsDir } from "../paths/yaco-home.ts";

export const QUESTION_TOOLS = new Set(["AskUserQuestion", "request_user_input"]);

export const ASYNC_QUESTION_TOOL = "request_user_input_async";

/** Codex asks about its plan after the turn, with no call. The record has this name. */
export const CODEX_PLAN = "Plan";

export interface PromptRecord {
  id: string;
  /** `createdAt` of the session state: a record of an earlier session is ignored. */
  session: string;
  at: string;
  tool: string;
  input?: unknown;
  cwd: string;
  call: string;
  toolUseId?: string;
  open: boolean;
  terminalOnly?: true;
  early?: true;
  agentType?: string;
}

export interface QuestionAnswer {
  options: number[];
  text?: string;
}

export type PromptReply = { answers: QuestionAnswer[] } | { decision: "allow" | "deny"; text?: string; row?: string };

export type PromptResult = PromptReply & {
  id: string;
  state: "confirmed" | "unknown" | "partial";
};

export type PromptPermission =
  | { kind: "command"; command: string; description?: string; background?: true; timeoutMs?: number }
  | { kind: "write"; path: string; content: string }
  | { kind: "edit"; path: string; before: string; after: string }
  /** Of Codex. `files`: as the patch names them. */
  | { kind: "patch"; patch: string; files: string[] }
  /** That of Codex is in no file. */
  | { kind: "plan"; path?: string; plan: string };

export interface PromptQuestion {
  header: string;
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export const RESULTS_FILE = "_results.json";
export const MAX_PROMPT_FILES = 32;

export function promptsRoot(): string {
  const override = process.env["YACO_AGENT_SESSIONS_DIR"];
  return override ? join(override, "prompts") : promptsDir();
}

export const promptDir = (handle: string): string => join(promptsRoot(), handle);

export type OpenPrompt = PromptRecord & { agentId?: string };

export interface OpenPrompts {
  open: OpenPrompt[];
  complete: boolean;
}

export const recordFiles = (names: string[]): string[] =>
  names.filter((name) => name.endsWith(".json") && name !== RESULTS_FILE);

export interface PromptFile { file: string; raw: string | null }

function readRecord({ file, raw }: PromptFile): OpenPrompt | null {
  const record = parseRecord(raw!);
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

/** A damaged file has no results: an error here would stop each later answer and hook. A second
 * answer to one prompt still needs its dialog on the screen. */
export function parseResults(raw: string): PromptResult[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value as PromptResult[] : [];
  } catch {
    return [];
  }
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
