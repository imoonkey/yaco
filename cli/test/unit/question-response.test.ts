/** The answers that the providers reported in live sessions. */

import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { QuestionAnswer } from "../../src/lib/core/agent/prompts.ts";
import { hasAnswers } from "../../src/lib/core/agent/providers/question-response.ts";

const hook = (provider: string, line: number) =>
  JSON.parse(readFileSync(new URL(`../fixtures/prompt-hooks/${provider}-hooks.jsonl`, import.meta.url), "utf-8").split("\n")[line - 1]!) as
    { tool_input: unknown; tool_response: unknown };
const has = ({ tool_input, tool_response }: ReturnType<typeof hook>, answers: QuestionAnswer[]) => hasAnswers(tool_input, tool_response, answers);

it.each<[string, number, QuestionAnswer[]]>([
  ["claude", 4, [{ options: [], text: "violet 1 y\nsecond line" }]],
  ["claude", 8, [{ options: [1] }]],
  ["claude", 13, [{ options: [2], text: "my kiwi" }]],
  ["claude", 17, [{ options: [1] }, { options: [1] }]],
  ["codex", 2, [{ options: [1] }]],
  ["codex", 4, [{ options: [], text: "medium 1 y\nline two" }]],
])("%s, line %i", (provider, line, answers) => {
  const recorded = hook(provider, line);
  expect(has(recorded, answers)).toBe(true);
  // Another option or text of any question is another answer.
  for (const [i, answer] of answers.entries()) {
    for (const other of [{ options: [0] }, { ...answer, text: "other" }]) {
      expect(has(recorded, answers.with(i, other))).toBe(false);
    }
  }
  expect(has(recorded, [...answers, { options: [0] }])).toBe(false);
});

it("a response with no answers is no proof", () => {
  const { tool_input } = hook("codex", 2);
  for (const response of [undefined, null, "", "no JSON", "{\"answers\":{}}", "{\"answers\":null}", { answers: {} }]) {
    expect(hasAnswers(tool_input, response, [{ options: [1] }])).toBe(false);
  }
});
