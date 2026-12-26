import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { isUserPrompt } from "./agent-message.ts";
import { applyPromptEvent, deleteOpenRecords, readMainRecordId, readOpenPromptsSync } from "./prompt-store.ts";
import { ASYNC_QUESTION_TOOL, CODEX_PLAN, QUESTION_TOOLS, type PromptRecord } from "./prompts.ts";
import { deleteSession, followParentSession, followSession, hasEnded, readStates, sessionOwners, updateState } from "./session-state.ts";
import { applyBackgroundEvent, backgroundMoment, withTerminals, type BackgroundEvent, type BackgroundMoment } from "./background-store.ts";
import { claudeJobOf } from "./claude-job.ts";
import { applyToolEvent } from "./live-store.ts";
import { keyArgument, toolSubject } from "./tool-input.ts";
import { sleepSync } from "../sleep.ts";
import { clampClosing, clampNotice, endTurn, isResolvedSessionId, isUsageLimit, openTurn, setStatus, startCompact, type HookEvent, type SessionState } from "./model.ts";

/** The Stop of a turn can come together with the prompt of the next one. Wait, read the state
 * again, and give up when it changed. Short, because Codex waits for its hooks. */
export const STOP_DEBOUNCE_MS = 120;

export interface HookInput extends BackgroundEvent {
  hook_event_name?: string;
  session_id?: string;
  notification_type?: string;
  /** Of a compaction: "manual" or "auto". */
  trigger?: string;
  reason?: string;
  /** Of `StopFailure`. */
  error?: string;
  last_assistant_message?: string | null;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: string;
  prompt?: string;
  prompt_id?: string;
  permission_mode?: string;
  turn_id?: string;
  agent_id?: string;
  agent_type?: string;
  cwd?: string;
  /** Null for a thread of Codex that has none: its memory job, a title. */
  transcript_path?: string | null;
}

function questionNotice(toolInput: unknown): string | undefined {
  if (!toolInput || typeof toolInput !== "object") return undefined;
  const questions = (toolInput as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return undefined;
  const first = questions[0] as { question?: unknown; title?: unknown } | undefined;
  const text = first?.question ?? first?.title;
  return typeof text === "string" && text.trim() ? text : undefined;
}

function permissionNotice(toolName: string | undefined, toolInput: unknown): string | undefined {
  const keyArg = toolSubject(toolInput) || keyArgument(toolInput);
  if (!keyArg) return undefined;
  return toolName ? `${toolName}: ${keyArg}` : keyArg;
}

function fillNotice(next: SessionState, raw: string | undefined): void {
  if (!raw) return;
  const notice = clampNotice(raw);
  if (notice) next.notice = notice;
}

const COMPACT_EVENTS: ReadonlySet<HookEvent> = new Set(["PreCompact", "PostCompact", "SessionStart", "Notification", "SessionEnd"]);

const TURN_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function turnOf(input: HookInput): string | undefined {
  const id = input.prompt_id ?? input.turn_id;
  return !input.agent_id && typeof id === "string" && TURN_ID.test(id) ? id : undefined;
}

/** Hooks are separate processes, and an interrupted turn has no `Stop`: an event of a turn that
 * is over must not change what came after it. */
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
      // The last turn goes on if no other is open: a Stop hook of the user can demand that, but not
      // after an interrupt.
      return state.turn !== undefined || state.idleReason === "interrupted" || turn !== state.pastTurns.at(-1);
    default:
      return false;
  }
}

export function setBlocked(next: SessionState, toolName: string | undefined, toolInput: unknown): void {
  if (toolName !== undefined && QUESTION_TOOLS.has(toolName)) {
    setStatus(next, "blocked", "question");
    fillNotice(next, questionNotice(toolInput));
    return;
  }
  setStatus(next, "blocked", "permission");
  // Only into an empty notice: "Bash" must not replace "Bash: git push".
  fillNotice(next, permissionNotice(toolName, toolInput) ?? (next.notice ? undefined : toolName));
}

export function withOpenPrompts(state: SessionState, open: PromptRecord[]): SessionState {
  const oldest = open[0];
  if (!oldest) return state;
  const next = { ...state };
  setBlocked(next, oldest.tool, oldest.input);
  return next;
}

export function applyHookEvent(
  state: SessionState,
  event: HookEvent,
  sessionId: string,
  sessionAlive: boolean,
  notificationType?: string,
  toolName?: string,
  toolInput?: unknown,
  turn?: string,
  trigger?: string,
): SessionState | null {
  if (isLate(state, event, turn)) return null;
  const next: SessionState = { ...state };
  if (!COMPACT_EVENTS.has(event)) {
    delete next.beforeCompact; // A turn, so its idle is a new one.
    delete next.compacting;
  }
  const isQuestionTool = toolName !== undefined && QUESTION_TOOLS.has(toolName);

  switch (event) {
    case "SessionStart":
      // A late or second SessionStart must not end `processing`, a question or a permission request.
      // It ends each block of the startup.
      if (isMidSessionActive(next)) {
        // A Codex thread that `/new` opens names itself at its first prompt, when a
        // `send` has already set `processing`.
        if (!sessionId || sessionId === next.sessionId) return null;
        next.sessionId = sessionId;
        return next;
      }
      setStatus(next, "idle");
      if (sessionId && sessionId !== next.sessionId && next.idleReason === "limit") {
        next.idleReason = "interrupted"; // The user left the stopped thread.
        delete next.notice;
      }
      if (sessionId) next.sessionId = sessionId;
      return next;
    case "UserPromptSubmit":
      setStatus(next, "processing");
      if (turn) openTurn(next, turn);
      if (turn) next.turn = { id: next.turn!.id, startedAt: next.turn!.startedAt };
      if (sessionId) next.sessionId = sessionId;
      return next;
    case "Stop":
    case "StopFailure":
      // The end of a turn that had no event before it.
      if (next.idleReason === "limit") setStatus(next, "processing");
      setStatus(next, "idle");
      if (turn) endTurn(next, turn);
      return next;
    case "PreToolUse":
      // A turn that a background task starts has no prompt event.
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
      // Also after a failure, or a question that was cancelled would stay `blocked`.
      setStatus(next, "processing");
      return next;
    // An automatic compaction is a part of its turn. A `/compact` runs between turns: no Stop follows,
    // and a turn that is open then was interrupted.
    case "PreCompact":
      next.compacting = true;
      if (trigger !== "manual") return trigger === "auto" && next.status === "processing" ? next : null;
      startCompact(next);
      endTurn(next);
      return next;
    case "PostCompact":
      delete next.compacting;
      if (trigger !== "manual" || next.turn) return state.compacting ? next : null;
      setStatus(next, "idle");
      return next;
    case "PermissionRequest":
      // Claude fires PermissionRequest for a question tool too.
      setBlocked(next, toolName, toolInput);
      return next;
    case "Notification":
      if (notificationType === "permission_prompt") {
        // Claude also sends it while a question waits, without a tool name: the question must stay.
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

function isMidSessionActive(state: SessionState): boolean {
  if (state.status === "processing") return true;
  return (
    state.status === "blocked" &&
    (state.blockReason === "permission" || state.blockReason === "question")
  );
}

/** The end of a tool of a subagent is no new work. A call is: a subagent in the background goes on. */
const isEndWhileIdle = ({ status }: SessionState, event: string, { agent_id }: HookInput): boolean =>
  status === "idle" && agent_id !== undefined && (event === "PostToolUse" || event === "PostToolUseFailure");

export function processHookEvent(
  state: SessionState,
  eventName: string,
  input: HookInput,
  sessionAlive = true,
): SessionState | null {
  // A signal ended it: a restore must see the turn that was open.
  if (eventName === "SessionEnd" && input.reason === "other") return null;
  return applyHookEvent(
    state,
    eventName as HookEvent,
    input.session_id ?? "",
    sessionAlive,
    input.notification_type,
    input.tool_name,
    input.tool_input,
    turnOf(input),
    input.trigger,
  );
}

function isFromUser(eventName: string, { agent_id, prompt, tool_name }: HookInput): boolean {
  if (agent_id) return false;
  if (eventName === "UserPromptSubmit") return typeof prompt === "string" && isUserPrompt(prompt);
  return eventName === "PostToolUse" && tool_name !== undefined && QUESTION_TOOLS.has(tool_name);
}

/** A subagent can have a mode of its own. */
const withMode = (state: SessionState, event: HookEvent, input: HookInput): SessionState => {
  const { permission_mode, agent_id } = input;
  return !permission_mode || agent_id || isLate(state, event, turnOf(input)) || state.permissionMode === permission_mode ? state : { ...state, permissionMode: permission_mode };
};

function nextState(state: SessionState, eventName: string, input: HookInput, sessionAlive: boolean, refused: PromptRecord[]): SessionState | null {
  const [oldest] = readOpenPromptsSync(state.handle, state.createdAt).open;
  // The plan of Codex waits after its turn, and a Stop hook of the user can make that turn go on.
  const idleReason = eventName === "PreCompact" ? "interrupted" as const : undefined;
  const before = oldest?.tool === CODEX_PLAN ? { ...state, status: "idle" as const, blockReason: undefined, idleReason } : state;
  const isEnd = isEndWhileIdle(state, eventName, input);
  const accepted = isEnd ? null : processHookEvent(before, eventName, input, sessionAlive);
  const isPrompt = eventName === "UserPromptSubmit";
  const isScheduled = isPrompt && ((state.spawnedBy === "schedule" && !state.turn && !state.pastTurns)
    || (state.scheduledCommand !== undefined && input.prompt?.trim() === state.scheduledCommand));
  if (accepted && isPrompt) delete accepted.scheduledCommand;
  if (accepted && !isScheduled && isFromUser(eventName, input)) accepted.userAt = new Date().toISOString();
  if (refused.length > 0) deleteOpenRecords(state.handle, refused);
  if (accepted || isEnd) {
    applyPromptEvent(state.handle, state.createdAt, {
      event: eventName as HookEvent, tool: input.tool_name, input: input.tool_input, response: input.tool_response,
      toolUseId: input.tool_use_id, agentId: input.agent_id, agentType: input.agent_type, cwd: input.cwd,
    });
  }
  const { open } = readOpenPromptsSync(state.handle, state.createdAt);
  // The same prompt is still the first one: no new edge, so no new notification. A block without a
  // record is of the screen: a subagent that works does not end it.
  const isOnScreen = oldest === undefined && state.status === "blocked" && isMidSessionActive(state);
  const unchanged = oldest ? oldest.id === open[0]?.id : isOnScreen && Boolean(input.agent_id);
  const { sessionId, turn, pastTurns, userAt } = accepted ?? state;
  const base = unchanged ? { ...state, sessionId, turn, pastTurns, userAt } : accepted ?? state;
  const next = withMode(withOpenPrompts(base, open), eventName as HookEvent, input);
  // No write of an equal state: the stale check of a `blocked` one counts from the last write.
  const isRepeat = next.status === "blocked" && JSON.stringify(next) === JSON.stringify(state);
  return next === state || isRepeat ? null : next;
}

/** Older than any hook or paint that is late. */
const REFUSED_MIN_AGE_MS = 15_000;
/** A repaint can show the box for a moment before the next dialog. */
const SECOND_LOOK_MS = 300;

/** Claude refuses some requests itself after 2 minutes, and no hook tells it. Then the next call
 * comes while the input box is open again. */
async function refusedRequests({ handle, createdAt, provider }: SessionState): Promise<PromptRecord[]> {
  const { open } = readOpenPromptsSync(handle, createdAt);
  const isOld = ({ tool, at }: PromptRecord) => !QUESTION_TOOLS.has(tool) && Date.now() - Date.parse(at) >= REFUSED_MIN_AGE_MS;
  if (open.length === 0 || !open.every(isOld)) return [];
  const [{ captureScreen }, { inputBoxOpen }] = await Promise.all([import("./tmux.ts"), import("./providers/input-box.ts")]);
  try {
    if (!inputBoxOpen(captureScreen(handle), provider)) return [];
    sleepSync(SECOND_LOOK_MS);
    return inputBoxOpen(captureScreen(handle), provider) ? open : [];
  } catch {
    return []; // Not seen is not gone.
  }
}

/** Without what changes while no event of the session comes (a rename, the time of a message, a
 * `/clear` of the parent), and without what is only shown. */
function momentOf({ permissionMode: _______, compacting: ______, handle: _, userAt: __, parentSession: ___, parentCreatedAt: ____, parentSessionId: _____, ...moment }: SessionState): string {
  return JSON.stringify(moment);
}

/** What takes time (the pause, the log of the provider, tmux) comes before the state lock. */
export async function runHookEventForSession(
  session: SessionState,
  eventName: string,
  input: HookInput,
): Promise<void> {
  const before = followSession(session); // A rename can come before this read.
  if (!before) return;

  const isStop = eventName === "Stop" || eventName === "StopFailure";
  // Claude names the session of the parent when a subagent fails.
  if (isStop && input.agent_id) return;
  if (eventName === "PermissionRequest" && before.provider === "codex" && await isReviewedByCodex(input)) return;
  let moment: BackgroundMoment | null = null;
  trackLive(before, "background work", () => {
    if (input.transcript_path) moment = backgroundMoment(before, input.transcript_path);
  });
  const refused = eventName === "PreToolUse" ? await refusedRequests(before) : [];
  const lastCall = readMainRecordId(before.handle, before.createdAt);
  if (isStop) sleepSync(STOP_DEBOUNCE_MS);
  if (isStop && before.provider === "codex") moment = await lookAtTerminals(before, moment);
  // It came before the Stop of its turn was written, so this is the end of that turn.
  const endsTurn = eventName === "PostCompact" && input.trigger === "manual" && !before.beforeCompact;
  const end = endsTurn ? await (await import("./providers/output.ts")).turnStateFromTranscript(before, input.transcript_path ?? undefined) : null;
  const closing = isStop ? await closingOf(input, eventName === "StopFailure")
    : end?.idleReason || end?.notice ? end.notice ?? null : endsTurn ? await lastAnswerInLog(before, input) : null;
  // After this hook Codex opens a menu about its plan, and tells nobody.
  const plan = eventName === "Stop" && before.provider === "codex" ? await planOf(input) : null;
  if (plan) input = { ...input, tool_name: CODEX_PLAN, tool_input: { plan } };
  const sessionAlive = eventName !== "SessionEnd" || (await import("./tmux.ts")).hasSession(before.handle);

  let found = false;
  const change = (state: SessionState): SessionState | null => {
    found = true;
    if (state.status === "crashed") return null; // A hook of the agent that died.
    // The user opened another thread while the hook waited.
    if (state.sessionId !== session.sessionId && state.sessionId !== input.session_id) return null;
    // Any change since the Stop came means that a newer event won.
    if (isStop && momentOf(state) !== momentOf(before)) return null;
    // The prompt of a subagent keeps the state the same, so a new call counts too.
    const call = readMainRecordId(state.handle, state.createdAt);
    if (isStop && call !== null && call !== lastCall) return null;
    const next = nextState(state, eventName, input, sessionAlive, refused);
    trackLive(state, "running tools", () => trackTools(state, eventName as HookEvent, input));
    // An old Stop does not tell what runs now, and the Stop of a turn has told what began in it.
    if (moment && !isLate(state, eventName as HookEvent, turnOf(input))) {
      const at = moment;
      trackLive(state, "background work", () => applyBackgroundEvent(state, eventName as HookEvent, input, at));
    }
    if (next?.status === "idle" && input.error === "rate_limit" && isUsageLimit(closing ?? "")) next.idleReason = "limit";
    if (next?.status === "idle" && end?.idleReason) next.idleReason = end.idleReason;
    if (next?.status === "idle" && closing) fillNotice(next, clampClosing(closing));
    return next;
  };
  let written = updateState(before, change);
  // A rename can move the state while the hook waits.
  const moved = found ? null : followSession(before);
  if (moved) written = updateState(moved, change);
  if (written && written.sessionId !== before.sessionId) followParentSession(before, written);
  if (written && eventName === "UserPromptSubmit" && written.userAt !== before.userAt && !await forgetTimer(before, written, input)) {
    await closeAnsweredAsks(written, input.prompt!);
  }
  if (written && !isResolvedSessionId(before.sessionId) && (eventName === "SessionStart" || eventName === "UserPromptSubmit")) {
    (await import("./origin.ts")).recordOriginIfResolved(written);
  }
}

/** The status must be written without it, and an open question can still be closed by hand. */
async function closeAnsweredAsks({ handle, sessionId }: SessionState, prompt: string): Promise<void> {
  try {
    await (await import("./asks.ts")).closeAnswered(sessionId, prompt);
  } catch (error) {
    console.error(`yaco: cannot close the answered question of ${handle}: ${(error as Error).message}`);
  }
}

/** Claude writes the record of a prompt while the hook runs. */
const PROMPT_RECORD_WAIT_MS = 500;
const PROMPT_RECORD_POLL_MS = 25;

/** A timer of Claude (`/loop`, a wakeup) sends a prompt as the user does, and only the log tells
 * them apart: then the message before it is still the last one of the user. True for a timer. */
async function forgetTimer(before: SessionState, written: SessionState, input: HookInput): Promise<boolean> {
  const turn = turnOf(input);
  // A timer waits for the end of a turn, so a prompt during one is of the user.
  if (written.provider !== "claude" || !turn || turn === before.turn?.id) return false;
  // The first hook of a session comes before its log.
  if (!input.transcript_path || !existsSync(input.transcript_path)) return false;
  const { promptSourceOf } = await import("./providers/output.ts");
  let source: string | null = null;
  for (const end = Date.now() + PROMPT_RECORD_WAIT_MS; source === null && Date.now() < end;) {
    source = await promptSourceOf(input.transcript_path, turn);
    if (source === null) sleepSync(PROMPT_RECORD_POLL_MS);
  }
  if (source !== "system") return false;
  updateState(written, (state) => (state.userAt === written.userAt ? { ...state, userAt: before.userAt } : null));
  return true;
}

async function lookAtTerminals({ handle }: SessionState, moment: BackgroundMoment | null): Promise<BackgroundMoment | null> {
  if (!moment?.held?.tasks.length) return moment;
  const [{ captureScreen }, { codexTerminals }] = await Promise.all([import("./tmux.ts"), import("./providers/codex-terminals.ts")]);
  try {
    return withTerminals(moment, codexTerminals(captureScreen(handle)));
  } catch {
    return moment; // Not seen is not known.
  }
}

/** This is only shown: the status must be written without it. */
function trackLive({ handle }: SessionState, what: string, track: () => void): void {
  try {
    track();
  } catch (error) {
    console.error(`yaco: cannot keep the ${what} of ${handle}: ${(error as Error).message}`);
  }
}

/** An end that is late for the status still ends its own tool, but a start that is late starts
 * nothing. */
function trackTools(state: SessionState, event: HookEvent, input: HookInput): void {
  const turn = turnOf(input);
  if (!turn || (event === "PreToolUse" && isLate(state, event, turn))) return;
  applyToolEvent(state.handle, event, turn, input);
}

async function isReviewedByCodex({ transcript_path: path, turn_id: turn, tool_name: tool }: HookInput): Promise<boolean> {
  if (tool?.startsWith("mcp__")) return false; // Its server can have a reviewer of its own.
  return Boolean(path && turn) && (await import("./providers/output.ts")).codexReviewsRequests(path!, turn!);
}

async function planOf({ transcript_path: path, turn_id: turn }: HookInput): Promise<string | null> {
  return path && turn ? (await import("./providers/output.ts")).codexPlanOf(path, turn) : null;
}

/** The last answer of the log can be one of an older turn: Claude writes the newest one a moment after
 * its Stop hook. No text is better than a wrong one. */
async function closingOf(input: HookInput, isFailure: boolean): Promise<string | null> {
  const { last_assistant_message: text } = input;
  if (typeof text === "string" && text.trim()) return text;
  if (!isFailure || !input.transcript_path) return null;
  const [{ lastFinalFromTranscript }, { isTurnRecord, turnEndOf }] = await Promise.all([import("./providers/output.ts"), import("./providers/turn-end.ts")]);
  let failure: string | null = null;
  await lastFinalFromTranscript(input.transcript_path, (line) => {
    const end = turnEndOf(line);
    if (end?.kind === "failed") failure = end.text;
    else if (isTurnRecord(line)) failure = null;
    return null;
  });
  return failure;
}

/** For a `/compact`, which begins after the answer. */
async function lastAnswerInLog(state: SessionState, input: HookInput): Promise<string | null> {
  const { claudeOutput, codexOutput, lastFinalFromTranscript, resolveCodexLogPath } = await import("./providers/output.ts");
  const isCodex = state.provider === "codex";
  const path = isCodex ? await resolveCodexLogPath(state) : input.transcript_path;
  return path ? lastFinalFromTranscript(path, (isCodex ? codexOutput() : claudeOutput()).classifyLine) : null;
}

/** The hooks are global, so they run for each provider process of the machine. Never ask tmux for
 * "the current session": outside of tmux it names the one that was active last, and the event
 * would go to another agent. */
export async function runHookEvent(eventName: string, input: HookInput): Promise<void> {
  const states = readStates().filter((state) => !hasEnded(state));
  const session = await sessionOf(eventName, input, states);
  const isExit = eventName === "SessionEnd" && input.reason !== "clear" && input.reason !== "resume";
  // The same thread can also be open in another process, which ends alone.
  if (session?.pane && isExit && (await import("./whoami.ts")).unmanagedAgent()?.pid === session.pid) return deleteSession(session);
  if (session) await runHookEventForSession(session, eventName, input);
}

async function sessionOf(eventName: string, input: HookInput, states: readonly SessionState[]): Promise<SessionState | undefined> {
  const sessionId = input.session_id ?? "";
  const owners = sessionId ? sessionOwners(states, sessionId) : [];
  if (owners.length === 1) return owners[0];
  if (owners.length === 0) {
    const moved = states.find((state) => claudeJobOf(state)?.sessionId === sessionId);
    if (moved && input.source === "fork") return undefined;
    if (moved) await (await import("./follow-asks.ts")).followAsks(moved);
    const written = moved && updateState(moved, (state) => ({ ...state, sessionId }));
    if (written) {
      followParentSession(moved, written);
      (await import("./origin.ts")).recordOriginIfResolved(written);
    }
    if (moved) return written ?? undefined;
  }
  if (owners.length === 0 && !opensThread(eventName, input)) return undefined;
  const { resolveWhoamiMatch } = await import("./whoami.ts");
  const match = resolveWhoamiMatch({ hookSessionId: sessionId, states });
  if (match) return states.find((state) => state.handle === match.handle);
  return owners.length === 0 ? (await import("./adopt.ts")).adoptSession(input) ?? undefined : undefined;
}

/** An id that no session holds is that of a thread that the user opened (`/new`, `/clear`,
 * `/resume`), or of one that runs beside it: the memory job of Codex, a title, a side chat. */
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
