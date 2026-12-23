/** What a provider reports for a question call that is done: the proof that an answer
 *  arrived. -> See: `doc/main/cli/prompts.md#answer`. */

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

/** True when the response has exactly these answers. Claude gives one text for each
 *  question; Codex gives a list by the id of the question, with own words as a note. */
export function hasAnswers(input: unknown, response: unknown, answers: QuestionAnswer[]): boolean {
  const questions = questionsOf(input);
  const given = parseResponse(response);
  if (!questions || !given || questions.length !== answers.length) return false;
  const { questions: raw } = input as { questions: { id?: unknown }[] };
  return questions.every(({ question, options: all }, i) => {
    const { options, text } = answers[i]!;
    const labels = options.map((option) => all[option]?.label);
    const { id } = raw[i]!;
    if (typeof id !== "string") return given[question] === [...labels, ...(text === undefined ? [] : [text])].join(", ");
    const expected = text === undefined ? labels : [CODEX_TEXT_ROW, `user_note: ${text}`];
    return JSON.stringify((given[id] as { answers?: unknown } | undefined)?.answers) === JSON.stringify(expected);
  });
}
