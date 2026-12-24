/** What a blocked session asks, for the app server: the async reads of the prompt records
 *  over one pane capture of the caller. It writes nothing and presses nothing.
 *  -> See: `doc/main/cli/prompts.md#which-prompt`. */

import { readOpenPrompts, readPromptResults } from "./prompts.ts";
import { viewPrompt, type PromptView } from "./prompt-view.ts";

export type { PromptView };

/** Give it a screen that was captured before the call: the hook of a dialog comes before
 *  its first paint, so then its record is there. */
export async function readPromptView(
  { handle, createdAt, provider }: { handle: string; createdAt: string; provider: string },
  rawScreen: string,
): Promise<PromptView> {
  const [prompts, results] = await Promise.all([readOpenPrompts(handle, createdAt), readPromptResults(handle)]);
  return viewPrompt(prompts, results, rawScreen, provider);
}
