/** Which recorded prompt is on the screen, and whether Chat can answer it. The state file
 *  does not know: with two agents that ask, it has the last hook, and the screen the first.
 *
 *  Pure. The app server shows with it what `yaco agent answer` accepts.
 *  -> See: `doc/main/cli/prompts.md#which-prompt`. */

import type { OpenPrompt, OpenPrompts, PromptPermission, PromptQuestion, PromptRecord, PromptResult } from "./prompts.ts";
import { questionsOf, QUESTION_TOOLS } from "./prompts.ts";
import { isUntouched, readDialog, showsQuestions, type Dialog } from "./providers/dialog.ts";
import { couldShow, permissionOf, readPermission, showsPermission, type PermissionDialog } from "./providers/permission.ts";
import { responseKeys } from "./providers/question-response.ts";

export interface QuestionMatch {
  record: OpenPrompt;
  questions: PromptQuestion[];
  dialog: Dialog;
}

export interface PermissionMatch {
  record: OpenPrompt;
  permission: PromptPermission;
  dialog: PermissionDialog;
}

export type PromptMatch = QuestionMatch | PermissionMatch;

/** What Chat shows. */
export interface PromptView {
  /** The prompt; absent when it is not known which one the screen shows. */
  id?: string;
  questions?: PromptQuestion[];
  permission?: PromptPermission;
  /** Where the command runs. */
  cwd?: string;
  agentType?: string;
  /** The subagent that asks; absent when its id is not known. */
  agentId?: string;
  answerable: boolean;
  /** Why Chat cannot answer. */
  reason?: string;
  /** What the user must know before the answer. */
  note?: string;
}

/** At its end Codex closes the dialog itself, and a key would go to what comes next. */
const MIN_SECONDS_LEFT = 3;

const secondsLeft = (dialog: Dialog | PermissionDialog) => ("kind" in dialog && dialog.kind === "question" ? dialog.secondsLeft : null);

/** Also when a narrow terminal cuts the time off. */
function isExpiring(dialog: Dialog | PermissionDialog): boolean {
  const left = secondsLeft(dialog);
  return left !== null && !(left >= MIN_SECONDS_LEFT);
}

export const REASONS = {
  unknown: "Not confirmed. Check Terminal.",
  partial: "Part of the answer is in Terminal. Finish it there.",
  confirmed: "Already answered.",
  begun: "Somebody began to answer in Terminal. Finish it there.",
  notShown: "The terminal does not show this question in a form that Chat can check.",
  notComplete: "Chat cannot check this request: the terminal hides a part of it, or shows it in another form.",
  uncertain: "It is not certain which request the terminal shows.",
  notRecorded: "Chat does not know what the terminal asks.",
  otherKind: "Chat cannot check this request. Answer it in Terminal.",
  sameKey: "Two of the questions have the same name. Answer them in Terminal.",
  subagent: "A subagent asks. Answer it in Terminal.",
  expiring: "The agent soon goes on without an answer. Answer it in Terminal.",
} as const;

const recordQuestions = (record: PromptRecord): PromptQuestion[] | null =>
  QUESTION_TOOLS.has(record.tool) ? questionsOf(record.input) : null;

const recordPermission = ({ tool, input }: PromptRecord): PromptPermission | null =>
  (QUESTION_TOOLS.has(tool) ? null : permissionOf(tool, input));

/** The one open prompt that the screen shows, or why there is none. */
export function matchPrompt({ open, complete }: OpenPrompts, rawScreen: string, providerId: string): PromptMatch | string {
  if (open.length === 0 && complete) return REASONS.notRecorded;
  // Each other prompt could be the one on the screen.
  if (!complete || open.some((record) => record.terminalOnly)) return REASONS.uncertain;
  // Its dialog can look like that of another record.
  const isUnknown = (record: PromptRecord) => !recordQuestions(record) && !recordPermission(record);
  if (open.length > 1 && open.some(isUnknown)) return REASONS.uncertain;
  const asked = readDialog(rawScreen, providerId);
  const requested = readPermission(rawScreen, providerId);
  const matches = open.flatMap((record): PromptMatch[] => {
    const questions = recordQuestions(record);
    if (asked && questions && showsQuestions(asked, questions)) return [{ record, questions, dialog: asked }];
    const permission = recordPermission(record);
    return requested && permission && showsPermission(requested, permission, record) ? [{ record, permission, dialog: requested }] : [];
  });
  if (matches.length > 1) return REASONS.uncertain;
  const [match] = matches;
  if (!match) {
    if (open.length > 1) return REASONS.uncertain;
    if (QUESTION_TOOLS.has(open[0]!.tool)) return REASONS.notShown;
    return recordPermission(open[0]!) ? REASONS.notComplete : REASONS.otherKind;
  }
  if ("permission" in match) {
    const others = open.filter((record) => record !== match.record).map(recordPermission);
    return others.some((other) => other && couldShow(match.dialog, other)) ? REASONS.uncertain : match;
  }
  if (!responseKeys(match.record.input)) return REASONS.sameKey;
  // How a TUI names the subagent of a question was never seen, so it cannot be compared.
  if (match.record.agentType !== undefined) return REASONS.subagent;
  return isExpiring(match.dialog) ? REASONS.expiring : match;
}

export function viewPrompt(prompts: OpenPrompts, results: PromptResult[], rawScreen: string, providerId: string): PromptView {
  const match = matchPrompt(prompts, rawScreen, providerId);
  const record = typeof match !== "string" ? match.record : prompts.open.length === 1 && prompts.complete ? prompts.open[0]! : null;
  const result = results.find((held) => held.id === record?.id);
  const reason = result ? REASONS[result.state]
    : typeof match === "string" ? match
    : "permission" in match || isUntouched(match.dialog) ? undefined : REASONS.begun;
  const questions = record && recordQuestions(record);
  const permission = record && recordPermission(record);
  const left = typeof match === "string" ? null : secondsLeft(match.dialog);
  const note = left !== null ? `The agent goes on without an answer in ${left} s.`
    : typeof match !== "string" && "permission" in match ? match.dialog.warning : undefined;
  return {
    ...(record ? { id: record.id } : {}),
    ...(questions ? { questions } : {}),
    ...(permission ? { permission, cwd: record.cwd } : {}),
    ...(record?.agentType ? { agentType: record.agentType } : {}),
    ...(record?.agentId ? { agentId: record.agentId } : {}),
    answerable: reason === undefined,
    ...(reason ? { reason } : {}),
    ...(note ? { note } : {}),
  };
}
