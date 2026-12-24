/** Pure hook-event state transitions.
 *
 *  This is the canonical authority for "what happens to session state when a
 *  provider fires hook event X". The CLI entry point (commands/agent/hook-event.ts)
 *  wires stdin / live tmux into this function — everything testable lives here.
 */
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { isUserPrompt } from "./agent-message.ts";
import { applyPromptEvent, readMainRecordId, readOpenPromptsSync } from "./prompt-store.ts";
import { ASYNC_QUESTION_TOOL, QUESTION_TOOLS, type PromptRecord } from "./prompts.ts";
import { deleteSession, followSession, hasEnded, readStates, sessionOwners, updateState } from "./session-state.ts";
import { applyBackgroundEvent, backgroundMoment, type BackgroundEvent, type BackgroundMoment } from "./background-store.ts";
import { claudeJobOf } from "./claude-job.ts";
import { applyToolEvent } from "./live-store.ts";
import { keyArgument } from "./tool-input.ts";
import { sleepSync } from "../sleep.ts";
import { clampClosing, clampNotice, endTurn, isResolvedSessionId, openTurn, setStatus, type HookEvent, type SessionState } from "./model.ts";

/** Re-check window for Stop/StopFailure debounce. The provider event loop
 *  can re-emit Stop for turn N concurrently with UserPromptSubmit for
 *  turn N+1; if Stop wins the race, it overwrites the newer processing
 *  state back to idle. We pause briefly,
 *  re-read the state file, and back off if it mutated during the pause
 *  (any mutation means a fresher event already won).
 *
 *  Kept short so synchronous Codex hooks return well inside the provider's
 *  default hook timeout; 120ms is large enough to absorb the inter-event
 *  jitter we observe in practice while keeping the total hook cost
 *  (start + pause + write) low. */
export const STOP_DEBOUNCE_MS = 120;

export interface HookInput extends BackgroundEvent {
  hook_event_name?: string;
  session_id?: string;
  notification_type?: string;
  /** Why a SessionEnd came. After `clear` and `resume` the process goes on. */
  reason?: string;
  /** Tool name from the hook payload (snake_case, kept verbatim per provider). */
  tool_name?: string;
  /** Tool arguments from the gating/question hook payload. Same `questions[]`
   *  shape across Claude (`AskUserQuestion`) and Codex (`request_user_input`);
   *  provider-specific keys (`command`/`file_path`/`cmd`) for a permission tool.
   *  Narrowed by the pure notice extractors, never trusted structurally. */
  tool_input?: unknown;
  /** What the tool gave back: the answers of a question. */
  tool_response?: unknown;
  /** Absent on a PermissionRequest. The log of the provider has the same id. */
  tool_use_id?: string;
  /** The text of a UserPromptSubmit. */
  prompt?: string;
  /** The turn of the event: Claude, then Codex. */
  prompt_id?: string;
  turn_id?: string;
  /** Subagents only: they share the session id of their parent. */
  agent_id?: string;
  agent_type?: string;
  cwd?: string;
  /** The log of the thread. Null for a thread of Codex that has none: its memory job, a title.
   *  A Stop of Claude reads its tail to fill the idle notice. */
  transcript_path?: string | null;
}

/** Extract the line-2 notice for a `blocked(question)` edge: the first question's
 *  text. Claude `AskUserQuestion` and Codex `request_user_input` have it in `question`,
 *  Codex `request_user_input_async` in `title`. */
function questionNotice(toolInput: unknown): string | undefined {
  if (!toolInput || typeof toolInput !== "object") return undefined;
  const questions = (toolInput as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return undefined;
  const first = questions[0] as { question?: unknown; title?: unknown } | undefined;
  const text = first?.question ?? first?.title;
  return typeof text === "string" && text.trim() ? text : undefined;
}

/** Extract the line-2 detail for a `blocked(permission)` edge: `${tool}: ${arg}`.
 *  Pure `tool_input`-derived: returns undefined when there is no arg to show, so a
 *  payload-less re-affirmation never overwrites a richer existing notice. The
 *  bare tool name is handled by the caller (fills only an empty notice). */
function permissionNotice(toolName: string | undefined, toolInput: unknown): string | undefined {
  const keyArg = keyArgument(toolInput);
  if (!keyArg) return undefined;
  return toolName ? `${toolName}: ${keyArg}` : keyArg;
}

/** Set `next.notice` from a raw extracted value, sanitized + clamped. Payload-
 *  gated: a falsy/empty result leaves notice untouched (setStatus already cleared
 *  it on the edge), so a payload-less re-affirmation never erases a filled notice. */
function fillNotice(next: SessionState, raw: string | undefined): void {
  if (!raw) return;
  const notice = clampNotice(raw);
  if (notice) next.notice = notice;
}

const TURN_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The turn of the main agent that an event belongs to. */
export function turnOf(input: HookInput): string | undefined {
  const id = input.prompt_id ?? input.turn_id;
  return !input.agent_id && typeof id === "string" && TURN_ID.test(id) ? id : undefined;
}

/** The event is of a turn that is over, so it must not change the status of what came
 *  after it. Hooks are separate processes, and an interrupted turn has no `Stop`. */
function isLate(state: SessionState, event: HookEvent, turn: string | undefined): boolean {
  if (turn === undefined || !state.pastTurns?.includes(turn)) return false;
  switch (event) {
    case "PostToolUse":
    case "PostToolUseFailure":
      return true;
    case "Stop":
    case "StopFailure":
      // The last turn can end a second time, with a newer closing message.
      return state.status !== "idle" || turn !== state.pastTurns.at(-1);
    case "PreToolUse":
      // The last turn goes on if no other is open: a Stop hook of the user can demand that.
      return state.turn !== undefined || turn !== state.pastTurns.at(-1);
    default:
      return false;
  }
}

/** `blocked` on a question or a permission, with what the agent asks as the notice. */
export function setBlocked(next: SessionState, toolName: string | undefined, toolInput: unknown): void {
  if (toolName !== undefined && QUESTION_TOOLS.has(toolName)) {
    setStatus(next, "blocked", "question");
    fillNotice(next, questionNotice(toolInput));
    return;
  }
  setStatus(next, "blocked", "permission");
  // The bare tool name fills only an empty notice, so it cannot degrade a richer one
  // ("Bash: git push" → "Bash").
  fillNotice(next, permissionNotice(toolName, toolInput) ?? (next.notice ? undefined : toolName));
}

/** An open prompt keeps the session `blocked`, whatever the other agents of the session
 *  do: the oldest one gives the reason and the notice. */
export function withOpenPrompts(state: SessionState, open: PromptRecord[]): SessionState {
  const oldest = open[0];
  if (!oldest) return state;
  const next = { ...state };
  setBlocked(next, oldest.tool, oldest.input);
  return next;
}

/** Apply a hook event to a session state. Returns the next state, or null when
 *  no write is required (guard hit, or terminal end on a dead session). Another
 *  `sessionId` is that of a thread that the user opened (`opensThread`).
 *
 *  Last-event-wins: there is no explicit "unblock" event — the next
 *  processing/idle transition implicitly clears a `blocked` state. */
export function applyHookEvent(
  state: SessionState,
  event: HookEvent,
  sessionId: string,
  sessionAlive: boolean,
  notificationType?: string,
  toolName?: string,
  toolInput?: unknown,
  turn?: string,
): SessionState | null {
  if (isLate(state, event, turn)) return null;
  const next: SessionState = { ...state };
  // PreToolUse → blocked(question); Post(Failure) → processing: answered or cancelled.
  const isQuestionTool = toolName !== undefined && QUESTION_TOOLS.has(toolName);

  switch (event) {
    case "SessionStart":
      // Guard: never clobber a mid-session-active state — `processing` or a
      // mid-session block (`permission`/`question`). A late/duplicate
      // SessionStart only clears `starting`, `idle`, and `blocked(trust)`
      // (boot finished after the user granted trust).
      if (isMidSessionActive(next)) {
        // A Codex thread that `/new` opens names itself at its first prompt, when a
        // `send` has already set `processing`.
        if (!sessionId || sessionId === next.sessionId) return null;
        next.sessionId = sessionId;
        return next;
      }
      setStatus(next, "idle");
      if (sessionId) next.sessionId = sessionId;
      return next;
    case "UserPromptSubmit":
      setStatus(next, "processing");
      if (turn) openTurn(next, turn);
      // Also a message during the turn: that answers what the agent asked.
      if (turn) next.turn = { id: next.turn!.id, startedAt: next.turn!.startedAt };
      if (sessionId) next.sessionId = sessionId;
      return next;
    case "Stop":
    case "StopFailure":
      setStatus(next, "idle");
      if (turn) endTurn(next, turn); // Also one that nothing opened.
      return next;
    case "PreToolUse":
      // A question tool pauses the agent on the user; any other tool means work
      // is in progress. A turn that a background task starts has no prompt event.
      if (turn) openTurn(next, turn);
      if (turn && toolName === ASYNC_QUESTION_TOOL) {
        const text = clampNotice(questionNotice(toolInput) ?? "");
        next.turn = { ...next.turn!, question: { text, at: new Date().toISOString() } };
      }
      if (isQuestionTool) setBlocked(next, toolName, toolInput);
      else setStatus(next, "processing");
      return next;
    case "PostToolUse":
    case "PostToolUseFailure":
      // Question answered, cancelled, or failed → unblock; any other tool's
      // completion means work continues. Covering the failure edge keeps a
      // cancelled question from stranding blocked(question).
      setStatus(next, "processing");
      return next;
    case "PreCompact":
    case "PostCompact":
      // Compaction carries no status. Inside a turn the agent is already
      // `processing` and its Stop follows. Between turns (manual `/compact`,
      // Claude's idle compaction) no Stop follows, so a status set here stays
      // until the next turn — the agent waits on the user throughout.
      return null;
    case "PermissionRequest":
      // Claude fires PermissionRequest for a question tool too.
      setBlocked(next, toolName, toolInput);
      return next;
    case "Notification":
      // permission_prompt → blocked(permission); idle_prompt → idle; any other
      // notification type carries no status change.
      if (notificationType === "permission_prompt") {
        // Claude also fires permission_prompt while *waiting on a question*
        // (the notification has no tool_name to disambiguate). Don't downgrade
        // an active question block to a permission block.
        if (next.status === "blocked" && next.blockReason === "question") return null;
        setStatus(next, "blocked", "permission");
        return next;
      }
      if (notificationType === "idle_prompt") {
        setStatus(next, "idle");
        return next;
      }
      return null;
    case "SessionEnd":
      if (!sessionAlive) return null;
      setStatus(next, "idle");
      return next;
    default:
      return null;
  }
}

/** mid-session-active = `processing` OR a mid-session block
 *  (`blocked(permission)` / `blocked(question)`). A SessionStart must not
 *  overwrite these; `blocked(trust)` is a startup block and is *not* active. */
function isMidSessionActive(state: SessionState): boolean {
  if (state.status === "processing") return true;
  return (
    state.status === "blocked" &&
    (state.blockReason === "permission" || state.blockReason === "question")
  );
}

/** Apply an event given its name (validated against the union) and an input
 *  payload. Returns the next state to persist, or null if no write is needed. */
export function processHookEvent(
  state: SessionState,
  eventName: string,
  input: HookInput,
  sessionAlive = true,
): SessionState | null {
  return applyHookEvent(
    state,
    eventName as HookEvent,
    input.session_id ?? "",
    sessionAlive,
    input.notification_type,
    input.tool_name,
    input.tool_input,
    turnOf(input),
  );
}

/** The user sent a message, or answered a question of the agent. */
function isFromUser(eventName: string, { agent_id, prompt, tool_name }: HookInput): boolean {
  if (agent_id) return false;
  if (eventName === "UserPromptSubmit") return typeof prompt === "string" && isUserPrompt(prompt);
  return eventName === "PostToolUse" && tool_name !== undefined && QUESTION_TOOLS.has(tool_name);
}

/** The state after an event, together with its effect on the prompt records. */
function nextState(state: SessionState, eventName: string, input: HookInput, sessionAlive: boolean): SessionState | null {
  const accepted = processHookEvent(state, eventName, input, sessionAlive);
  if (accepted && isFromUser(eventName, input)) accepted.userAt = new Date().toISOString();
  const [oldest] = readOpenPromptsSync(state.handle, state.createdAt).open;
  if (accepted) {
    applyPromptEvent(state.handle, state.createdAt, {
      event: eventName as HookEvent, tool: input.tool_name, input: input.tool_input, response: input.tool_response,
      toolUseId: input.tool_use_id, agentId: input.agent_id, agentType: input.agent_type, cwd: input.cwd,
    });
  }
  const { open } = readOpenPromptsSync(state.handle, state.createdAt);
  // The same prompt is still the first one: no new status edge, so no new notification.
  // A block without a record is of the screen: a subagent that works does not end it.
  const isOnScreen = oldest === undefined && state.status === "blocked" && isMidSessionActive(state);
  const unchanged = oldest ? oldest.id === open[0]?.id : isOnScreen && Boolean(input.agent_id);
  const { sessionId, turn, pastTurns, userAt } = accepted ?? state;
  const base = unchanged ? { ...state, sessionId, turn, pastTurns, userAt } : accepted ?? state;
  const next = withOpenPrompts(base, open);
  // The stale check of a `blocked` state counts from its last write.
  const isRepeat = next.status === "blocked" && JSON.stringify(next) === JSON.stringify(state);
  return next === state || isRepeat ? null : next;
}

/** Read-apply-write for a known session, with Stop debounce. Extracted from
 *  runHookEvent so tests can drive the debounce without needing a live tmux session
 *  backing deriveHandle. What takes time (the pause, the provider log of the "Your
 *  turn" notice, tmux) comes before the state lock. */
export async function runHookEventForSession(
  session: SessionState,
  eventName: string,
  input: HookInput,
): Promise<void> {
  const before = followSession(session); // A rename can come before this read.
  if (!before) return;

  const isStop = eventName === "Stop" || eventName === "StopFailure";
  let moment: BackgroundMoment | null = null;
  trackLive(before, "background work", () => {
    if (before.provider === "claude" && input.transcript_path) moment = backgroundMoment(before, input.transcript_path);
  });
  const lastCall = readMainRecordId(before.handle, before.createdAt);
  if (isStop) sleepSync(STOP_DEBOUNCE_MS);
  const closing = isStop ? await idleFinalMessage(before, input) : null;
  const sessionAlive = eventName !== "SessionEnd" || (await import("./tmux.ts")).hasSession(before.handle);

  let found = false;
  const change = (state: SessionState): SessionState | null => {
    found = true;
    if (state.status === "crashed") return null; // A hook of the agent that died.
    // The user opened another thread while the hook waited.
    if (state.sessionId !== session.sessionId && state.sessionId !== input.session_id) return null;
    // A late Stop for turn N can race with the UserPromptSubmit for turn N+1. Any change
    // since the Stop came means that a fresher event already won.
    if (isStop && JSON.stringify({ ...state, handle: before.handle, userAt: before.userAt }) !== JSON.stringify(before)) return null;
    // The prompt of a subagent keeps the state the same, so a new call counts too.
    const call = readMainRecordId(state.handle, state.createdAt);
    if (isStop && call !== null && call !== lastCall) return null;
    const next = nextState(state, eventName, input, sessionAlive);
    trackLive(state, "running tools", () => trackTools(state, eventName as HookEvent, input));
    // An old Stop does not tell what runs now, and the Stop of a turn has told what began in it.
    if (moment && !isLate(state, eventName as HookEvent, turnOf(input))) {
      const at = moment;
      trackLive(state, "background work", () => applyBackgroundEvent(state, eventName as HookEvent, input, at));
    }
    if (next?.status === "idle" && closing) fillNotice(next, clampClosing(closing));
    return next;
  };
  let written = updateState(before, change);
  // A rename can move the state while the hook waits.
  const moved = found ? null : followSession(before);
  if (moved) written = updateState(moved, change);
  if (written && eventName === "UserPromptSubmit" && written.userAt !== before.userAt) await forgetTimer(before, written, input);
  if (written && !isResolvedSessionId(before.sessionId) && (eventName === "SessionStart" || eventName === "UserPromptSubmit")) {
    (await import("./origin.ts")).recordOriginIfResolved(written);
  }
}

/** Claude writes the record of a prompt while the hook runs. */
const PROMPT_RECORD_WAIT_MS = 500;
const PROMPT_RECORD_POLL_MS = 25;

/** A timer of Claude (`/loop`, a wakeup) sends a prompt as the user does, and only the log
 *  tells them apart: then the message before it is still the last one of the user. */
async function forgetTimer(before: SessionState, written: SessionState, input: HookInput): Promise<void> {
  const turn = turnOf(input);
  // A timer waits for the end of a turn, so a prompt during one is of the user.
  if (written.provider !== "claude" || !turn || turn === before.turn?.id) return;
  // The first hook of a session comes before its log.
  if (!input.transcript_path || !existsSync(input.transcript_path)) return;
  const { promptSourceOf } = await import("./providers/output.ts");
  let source: string | null = null;
  for (const end = Date.now() + PROMPT_RECORD_WAIT_MS; source === null && Date.now() < end;) {
    source = await promptSourceOf(input.transcript_path, turn);
    if (source === null) sleepSync(PROMPT_RECORD_POLL_MS);
  }
  if (source !== "system") return;
  updateState(written, (state) => (state.userAt === written.userAt ? { ...state, userAt: before.userAt } : null));
}

/** What the agent does is only shown: the status must be written without it. */
function trackLive({ handle }: SessionState, what: string, track: () => void): void {
  try {
    track();
  } catch (error) {
    console.error(`yaco: cannot keep the ${what} of ${handle}: ${(error as Error).message}`);
  }
}

/** Keep the running tools in step. An end that is late for the status still ends its own
 *  tool, but a start that is late starts nothing. */
function trackTools(state: SessionState, event: HookEvent, input: HookInput): void {
  const turn = turnOf(input);
  if (!turn || (event === "PreToolUse" && isLate(state, event, turn))) return;
  applyToolEvent(state.handle, event, turn, input);
}

/** The agent's closing message, for the idle ("Your turn") notice. Claude reads the
 *  transcript that the hook names; Codex resolves its rollout from the session id. */
async function idleFinalMessage(state: SessionState, input: HookInput): Promise<string | null> {
  const { claudeOutput, codexOutput, lastFinalFromTranscript, resolveCodexLogPath } = await import("./providers/output.ts");
  if (state.provider === "claude" && input.transcript_path) {
    return lastFinalFromTranscript(input.transcript_path, claudeOutput().classifyLine);
  }
  if (state.provider === "codex") {
    const path = await resolveCodexLogPath(state);
    return path ? lastFinalFromTranscript(path, codexOutput().classifyLine) : null;
  }
  return null;
}

/** End-to-end: parse stdin JSON, look up the live handle, apply the event,
 *  write the state if anything changed. Used by `yaco agent hook-event`.
 *
 *  Identity comes from `resolveWhoamiMatch` — the same resolver `agent whoami`
 *  uses — because the hook config is installed GLOBALLY and therefore runs for
 *  every provider process on the machine, not only the yaco-managed ones. It
 *  keys on the payload's session id, then the calling process's own pane, its
 *  provider session-id env and its ancestor pids, and returns a handle only
 *  when that handle owns a live state file. An agent that the user started in a
 *  tmux session of their own gets its state here (`adoptSession`). Asking tmux for "the current session" with no target does
 *  not have that property: outside tmux it answers with the server's
 *  most-recently-active session, so a foreign process's event would be applied
 *  to an unrelated live agent. */
export async function runHookEvent(eventName: string, input: HookInput): Promise<void> {
  const states = readStates().filter((state) => !hasEnded(state));
  const session = await sessionOf(eventName, input, states);
  const isExit = eventName === "SessionEnd" && input.reason !== "clear" && input.reason !== "resume";
  // The same thread can also be open in another process, which ends alone.
  if (session?.pane && isExit && (await import("./whoami.ts")).unmanagedAgent()?.pid === session.pid) return deleteSession(session);
  if (session) await runHookEventForSession(session, eventName, input);
}

/** The search of the process tree loads much code, and a session that is known needs none. */
async function sessionOf(eventName: string, input: HookInput, states: readonly SessionState[]): Promise<SessionState | undefined> {
  const sessionId = input.session_id ?? "";
  const owners = sessionId ? sessionOwners(states, sessionId) : [];
  if (owners.length === 1) return owners[0];
  if (owners.length === 0) {
    const moved = states.find((state) => claudeJobOf(state)?.sessionId === sessionId);
    // The log of a `fork` comes with its first prompt; until then the old one is to be shown.
    if (moved && input.source === "fork") return undefined;
    const written = moved && updateState(moved, (state) => ({ ...state, sessionId }));
    if (written) (await import("./origin.ts")).recordOriginIfResolved(written);
    if (moved) return written ?? undefined;
  }
  if (owners.length === 0 && !opensThread(eventName, input)) return undefined;
  const { resolveWhoamiMatch } = await import("./whoami.ts");
  const match = resolveWhoamiMatch({ hookSessionId: sessionId, states });
  if (match) return states.find((state) => state.handle === match.handle);
  return owners.length === 0 ? (await import("./adopt.ts")).adoptSession(input) ?? undefined : undefined;
}

/** An id that no session holds is that of a thread that the user opened (`/new`, `/clear`,
 *  `/resume`), or of one that runs beside it: the memory job of Codex, a title, a side chat. */
function opensThread(eventName: string, input: HookInput): boolean {
  return (eventName === "SessionStart" || eventName === "UserPromptSubmit")
    && !input.agent_id && input.transcript_path !== null && !isSideChat(input.transcript_path);
}

/** Codex names the parent of a side chat (`/side`) near the start of its log. */
function isSideChat(log: string | undefined): boolean {
  if (!log) return false;
  let fd: number;
  try {
    fd = openSync(log, "r");
  } catch {
    return false; // Claude makes the log of a new session after its first hook.
  }
  try {
    const head = Buffer.alloc(4096);
    return head.toString("utf-8", 0, readSync(fd, head, 0, head.length, 0)).includes('"attached_thread":true');
  } finally {
    closeSync(fd);
  }
}
