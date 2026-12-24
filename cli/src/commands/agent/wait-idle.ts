/** `yaco agent wait <handle> --idle` — block until the session does not work any more, and
 *  give the answer of its last turn. It follows the status, not the log.
 *  -> See: `doc/main/cli/state-contract.md#wait-for-an-idle-session`. */

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import type { BackgroundCount } from "../../lib/core/agent/background.ts";
import type { RuntimeSessionState, SessionState } from "../../lib/core/agent/model.ts";
import { readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { QUESTION_TOOLS } from "../../lib/core/agent/prompts.ts";
import { DEFAULT_MAX_LIFETIME_MS } from "../../lib/core/agent/providers/follow.ts";
import { readLastTurn } from "../../lib/core/agent/providers/last-turn.ts";
import { formatQuestion, type ClaudeQuestion } from "../../lib/core/agent/providers/output.ts";
import { followSession, isStale } from "../../lib/core/agent/session-state.ts";
import { assertStarted } from "../../lib/core/agent/startup-screen.ts";
import { resolveOutput, type AgentCompletionResult } from "./output.ts";
import { resolveSession } from "./status.ts";

export interface IdleResult extends Omit<AgentCompletionResult, "outcome"> {
  /** `none`: the last turn has no answer, and `text` is empty. */
  outcome: AgentCompletionResult["outcome"] | "none";
  /** What the session still runs: its end can start a turn. */
  background?: BackgroundCount;
}

export interface IdleOptions {
  timeoutMs?: number;
  /** Injectable for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  resolve?: (handle: string) => Promise<RuntimeSessionState | null>;
}

/** The read of one state file. */
const POLL_MS = 500;
/** A look at tmux and the processes. */
const RESOLVE_POLL_MS = 1000;
/** A message that waited starts its turn within this time after the end of the one before. */
const SETTLE_MS = 2000;
/** The same without an answer of this process: a session that starts, also with `--resume`,
 *  can be idle before its first prompt. */
const START_SETTLE_MS = 10_000;

export async function waitForIdle(handle: string, options: IdleOptions = {}): Promise<IdleResult> {
  const { state } = resolveOutput(handle);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const resolve = options.resolve ?? resolveSession;
  const deadline = now() + (options.timeoutMs ?? DEFAULT_MAX_LIFETIME_MS);

  /** The status that the session rests in, and since when. */
  let rest = null as { edge: string; since: number } | null;
  for (;;) {
    const held = followSession(state); // A rename can move it.
    const isWorking = held?.status === "processing" && !isStale(held.handle);
    const seen = isWorking ? held : held && await resolve(held.handle);
    if (!held || !seen || seen.status === "stopped") {
      throw new CliError(ErrCode.NOT_FOUND, `session "${handle}" ended`, { reason: "ENDED" });
    }
    if (seen.status === "crashed") {
      throw new CliError(ErrCode.NOT_FOUND, `session "${handle}" crashed (exit ${seen.exitCode ?? "unknown"})`, { reason: "CRASHED" });
    }
    if (seen.status === "processing" || seen.status === "starting") {
      rest = null;
    } else {
      const edge = `${seen.status} ${held.statusEnteredAt}`;
      if (rest?.edge !== edge) {
        const enteredAt = held.status === seen.status ? Date.parse(held.statusEnteredAt ?? "") : NaN;
        rest = { edge, since: Number.isNaN(enteredAt) ? now() : enteredAt };
      }
      const restedMs = now() - rest.since;
      if (restedMs >= SETTLE_MS) {
        const result = seen.status === "blocked" ? blockedResult(held, seen) : await idleResult(seen as SessionState, restedMs);
        if (result) return { handle, provider: state.provider, ...result };
      }
    }
    if (now() >= deadline) throw new CliError(ErrCode.TIMEOUT, `timed out waiting for "${handle}" to be idle`);
    await sleep(isWorking ? POLL_MS : RESOLVE_POLL_MS);
  }
}

type Outcome = Pick<IdleResult, "outcome" | "text" | "background">;

/** Null while it is not certain that the session is done. */
async function idleResult(session: SessionState, restedMs: number): Promise<Outcome | null> {
  const { answer, answeredAt = Infinity, background } = await readLastTurn(session);
  if (background?.agent) return null; // Its end starts a turn.
  const isNew = answer !== null && answeredAt >= Date.parse(session.createdAt);
  if (!isNew && restedMs < START_SETTLE_MS) return null;
  return {
    ...(answer === null ? { outcome: "none", text: "" } : { outcome: "final", text: answer }),
    ...(background && Object.keys(background).length > 0 && { background }),
  };
}

/** The question, or an error for what only the user can answer. */
function blockedResult(held: SessionState, { blockReason, notice = "" }: RuntimeSessionState): Outcome | null {
  if (blockReason === "question") return { outcome: "question", text: questionText(held) ?? notice };
  if (blockReason === undefined) {
    assertStarted(held);
    return null; // The startup screen is gone.
  }
  const what = blockReason === "trust" ? "a trust review" : "a permission";
  throw new CliError(ErrCode.CONFLICT, `session "${held.handle}" waits for ${what}; its user must answer. It asks: ${notice || "see its terminal"}`);
}

function questionText({ handle, createdAt }: SessionState): string | null {
  const [oldest] = readOpenPromptsSync(handle, createdAt).open;
  const questions = (oldest?.input as { questions?: unknown } | undefined)?.questions;
  return oldest && QUESTION_TOOLS.has(oldest.tool) && Array.isArray(questions) ? formatQuestion(questions as ClaudeQuestion[]) : null;
}
