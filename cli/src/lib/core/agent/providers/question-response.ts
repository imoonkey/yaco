/** The proof that an answer arrived. -> See: `doc/main/cli/prompts.md#answer` */

import { questionsOf, type QuestionAnswer } from "../prompts.ts";
import { CODEX_TEXT_ROW } from "./dialog.ts";

/** Codex sends its response as JSON text. */
function parseResponse(response: unknown): Record<string, unknown> | null {
  try {
    const value = (typeof response === "string" ? JSON.parse(response) : response) as { answers?: unknown } | null | undefined;
    return typeof value?.answers === "object" ? value.answers as Record<string, unknown> | null : null;
  } catch {
    return null;
  }
}

/** The id of each question in Codex, its text in Claude. Null when two are equal: then the
 * response cannot tell their answers apart. */
export function responseKeys(input: unknown): string[] | null {
  const { questions } = input as { questions: { id?: unknown; question: string }[] };
  const keys = questions.map(({ id, question }) => (typeof id === "string" ? id : question));
  return new Set(keys).size === keys.length ? keys : null;
}

/** Claude gives one text for each question; Codex gives a list, with own words as a note. */
export function hasAnswers(input: unknown, response: unknown, answers: QuestionAnswer[]): boolean {
  const questions = questionsOf(input);
  const given = parseResponse(response);
  const keys = questions && responseKeys(input);
  if (!keys || !given || questions.length !== answers.length) return false;
  return questions.every(({ options: all }, i) => {
    const { options, text } = answers[i]!;
    const labels = options.map((option) => all[option]?.label);
    const taken = given[keys[i]!];
    if (typeof taken === "string") return taken === [...labels, ...(text === undefined ? [] : [text])].join(", ");
    const expected = text === undefined ? labels : [CODEX_TEXT_ROW, `user_note: ${text}`];
    return JSON.stringify((taken as { answers?: unknown } | undefined)?.answers) === JSON.stringify(expected);
  });
}
