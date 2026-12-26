import { capturePane, captureScreen, isTmuxAvailable, isProcessAlive, listTmuxSessions, snapshotTmuxProbe, type TmuxProbe } from "../../lib/core/agent/tmux.ts";
import { readAncestry } from "../../lib/core/agent/processes.ts";
import { ancestorDistances } from "../../lib/core/agent/whoami.ts";
import { isIdle, showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { inputBoxOpen } from "../../lib/core/agent/providers/input-box.ts";
import { deleteOpenRecords, readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { CODEX_PLAN, type OpenPrompts } from "../../lib/core/agent/prompts.ts";
import { readPromptView, type PromptView } from "../../lib/core/agent/prompt-read.ts";
import { blockedOnScreen } from "../../lib/core/agent/asking-screen.ts";
import { asStartupBlock, isStartupBlock, startupScreen } from "../../lib/core/agent/startup-screen.ts";
import { sleepSync } from "../../lib/core/sleep.ts";
import { resolveClaudeLogPath, turnStateFromTranscript, type TranscriptTurnState } from "../../lib/core/agent/providers/output.ts";
import { readContextLeft } from "../../lib/core/agent/providers/context-left.ts";
import { claudeJobOf } from "../../lib/core/agent/claude-job.ts";
import { getProvider, hasProvider, listProviders } from "../../lib/core/agent/providers/index.ts";
import { readLastTurn } from "../../lib/core/agent/providers/last-turn.ts";
import type { BackgroundCount } from "../../lib/core/agent/background.ts";
import { isParentOf } from "../../lib/core/agent/projection.ts";
import { noSession } from "./no-session.ts";
import { relative } from "./usage.ts";
import { recordOriginIfResolved } from "../../lib/core/agent/origin.ts";
import { followAsks } from "../../lib/core/agent/follow-asks.ts";
import { readState, updateState, isStale, deleteSession, followParentSession, hasEnded, cleanupOrphans, listStateHandles, listByPath, statePath } from "../../lib/core/agent/session-state.ts";
import { clampClosing, clampNotice, isResolvedSessionId, validateName, setStatus, PENDING_SESSION_ID, type SessionState, type RuntimeSessionState } from "../../lib/core/agent/model.ts";
import { resolveProjectForPath, toSessionRow, type AgentSessionRow, type ProjectRef } from "../../lib/core/agent/index.ts";
import { readProjects, shellSessionsDir } from "../../lib/core/paths/index.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { which } from "../../lib/core/which.ts";
import { basename, join } from "node:path";
import { existsSync, statSync } from "node:fs";

const SECOND_LOOK_MS = 300;

interface StateStamp {
  mtimeMs: number;
  ino: number;
}

function readStateStamp(handle: string): StateStamp | null {
  try {
    const st = statSync(statePath(handle));
    return { mtimeMs: st.mtimeMs, ino: st.ino };
  } catch {
    return null;
  }
}

function sameStamp(a: StateStamp | null, b: StateStamp | null): boolean {
  return !!a && !!b && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
}

/** Below the wrapper of this very start (`buildWrappedCommand`): another one can have the name. The tmux
 * server is above it too, and its arguments name the first session that it had. */
function isOfLaunch({ createdAt }: SessionState, pid: number | null): pid is number {
  if (pid === null) return false;
  const processes = readAncestry([pid]);
  const above = ancestorDistances(processes, pid);
  return processes.some(({ pid, args }) => above.has(pid) && args?.startsWith("bash ") && args.includes(` ${createdAt} `));
}

/** Changes only `state` in memory, never the disk. */
function backfillStateMetadata(state: SessionState, handle: string, probe: TmuxProbe): boolean {
  let changed = false;
  // A session of an unknown provider has no adapter.
  const preferredCommand = hasProvider(state.provider) ? getProvider(state.provider).executable : undefined;
  const agentPid = probe.agentPid(handle, preferredCommand);

  if (agentPid && agentPid !== state.pid) {
    state.pid = agentPid;
    changed = true;
  }

  const job = claudeJobOf(state);
  if (job && job.sessionId !== state.sessionId && existsSync(resolveClaudeLogPath({ ...state, sessionId: job.sessionId })!)) {
    state.sessionId = job.sessionId;
    changed = true;
  }

  if (isResolvedSessionId(state.sessionId) || state.pid <= 0) return changed;

  const resolved = hasProvider(state.provider) && isOfLaunch(state, agentPid) ? getProvider(state.provider).sessionId.resolve(agentPid) : null;

  if (resolved) {
    state.sessionId = resolved;
    changed = true;
  } else if (!state.sessionId) {
    state.sessionId = PENDING_SESSION_ID;
    changed = true;
  }

  return changed;
}

function synthesizeState(handle: string, probe: TmuxProbe): RuntimeSessionState {
  const pid = probe.agentPid(handle) ?? 0;
  return {
    handle,
    provider: "unknown",
    sessionPath: "",
    pid,
    sessionId: PENDING_SESSION_ID,
    status: "stopped",
    createdAt: "",
  };
}

/** tmux sees one socket only: with a wrong `$TMUX` each live session looks dead, so the process
 * must be gone too. In a tmux session that yaco did not start, only the process counts. */
export function confirmedDead(tmuxAlive: boolean | null, state: Pick<SessionState, "pid" | "pane"> | null): boolean {
  if (state && hasEnded(state)) return true;
  if (tmuxAlive !== false) return false; // alive or uncertain: never delete
  return !isProcessAlive(state?.pid);
}

/** `persist` is what a reconcile writes; null when the disk is right. */
interface ResolveDetail {
  dead: boolean;
  state: RuntimeSessionState | null;
  persist: SessionState | null;
  stamp: StateStamp | null;
  /** The prompts that were open before two looks showed that no dialog is. */
  answered?: OpenPrompts;
}

function applyTurnState(state: SessionState, ts: TranscriptTurnState): SessionState {
  const corrected: SessionState = { ...state };
  setStatus(corrected, ts.status);
  if (ts.idleReason) corrected.idleReason = ts.idleReason;
  if (ts.notice) corrected.notice = clampClosing(ts.notice);
  return corrected;
}

function stateDrifted(from: SessionState, to: SessionState, changed: boolean): boolean {
  return changed
    || from.status !== to.status
    || from.blockReason !== to.blockReason
    || from.idleReason !== to.idleReason
    || from.statusEnteredAt !== to.statusEnteredAt
    || from.notice !== to.notice;
}

/** NO writes and NO deletes: the callers that only read use it too. */
async function resolveDetail(handle: string, probe: TmuxProbe): Promise<ResolveDetail> {
  const tmuxAlive = probe.alive(handle);
  const initialStamp = readStateStamp(handle);
  const state = readState(handle);
  const stamp = state ? initialStamp ?? readStateStamp(handle) : null;
  // Before the check for a dead session: only an explicit kill deletes a crash that nobody has
  // seen.
  if (state?.status === "crashed") {
    return { dead: false, state, persist: null, stamp };
  }
  if (confirmedDead(tmuxAlive, state)) {
    return { dead: true, state: null, persist: null, stamp };
  }

  if (!state) {
    return { dead: false, state: { ...synthesizeState(handle, probe), ...turnOnScreen(handle) }, persist: null, stamp };
  }

  const startup = state.status === "starting" ? startupScreen(state) : null;
  const changed = backfillStateMetadata(state, handle, probe);
  if (startup !== null) {
    const blocked = asStartupBlock(state, startup);
    return { dead: false, state: blocked, persist: blocked, stamp };
  }
  const asRecorded: ResolveDetail = { dead: false, state, persist: changed ? state : null, stamp };
  const invalidStatus = (state.status as string) === "stopped";
  if (!isStale(handle) && !invalidStatus) return asRecorded;

  if (state.status === "blocked") {
    // No hook comes when the user denies a request in the terminal, and the log can call a session
    // idle while a subagent asks. Only the screen shows a closed dialog.
    const isStartup = isStartupBlock(state);
    if (!isStartup && state.blockReason !== "permission" && state.blockReason !== "question") return asRecorded;
    const before = readOpenPromptsSync(handle, state.createdAt);
    if (!isInputOpenTwice(state)) return asRecorded;
    // Before the first prompt the log is of the run before, and work is the start itself.
    if (isStartup && isPaneBusy(handle)) return asRecorded;
    const ts = isStartup ? { status: "idle" as const } : await turnStateFromTranscript(state);
    const current = readState(handle);
    // A prompt behind the oldest one changes no state.
    const isChanged = !sameStamp(stamp, readStateStamp(handle)) || !sameOpen(before, readOpenPromptsSync(handle, state.createdAt));
    if (current && isChanged) return { dead: false, state: current, persist: null, stamp };
    const corrected = applyTurnState(state, ts ?? { status: isPaneBusy(handle) ? "processing" : "idle" });
    if (before.open.some(({ tool }) => tool === CODEX_PLAN)) {
      // The same turn goes on, and only with this record its next Stop counts.
      if (corrected.status === "processing") return asRecorded;
      // The plan was the news of a turn that did not fail.
      if (!corrected.idleReason && !corrected.notice) corrected.idleReason = "interrupted";
    }
    return { dead: false, state: corrected, persist: corrected, stamp, answered: before };
  }

  const asking = state.status === "processing" && probe.mayAsk(handle) ? lostBlock(state) : null;
  if (asking) return { dead: false, state: asking, persist: asking, stamp };

  const ts = state.status === "processing" ? await turnStateFromTranscript(state) : null;
  // Claude logs a `/compact` only when it is done: until then the log ends with the turn before it,
  // and only the screen shows the work.
  if (ts?.status === "idle" && isPaneBusy(handle)) return asRecorded;
  const turn = ts ?? turnOnScreen(handle);
  if (!turn) return asRecorded;
  const corrected = applyTurnState(state, turn);
  return { ...asRecorded, state: corrected, persist: stateDrifted(state, corrected, changed) ? corrected : null };
}

function lostBlock(state: SessionState): SessionState | null {
  try {
    return blockedOnScreen(state, captureScreen(state.handle));
  } catch {
    return null; // Not known, so nothing is corrected.
  }
}

/** Null when the screen cannot be read. It never tells of a block. */
function turnOnScreen(handle: string): TranscriptTurnState | null {
  try {
    return { status: isIdle(capturePane(handle, 15)) ? "idle" : "processing" };
  } catch {
    return null;
  }
}

const sameOpen = (a: OpenPrompts, b: OpenPrompts) => JSON.stringify(a) === JSON.stringify(b);

/** A repaint can show the box for a moment before the next dialog. */
function isInputOpenTwice(state: SessionState): boolean {
  if (!isInputOpen(state)) return false;
  sleepSync(SECOND_LOOK_MS);
  return isInputOpen(state);
}

function isInputOpen({ handle, provider }: Pick<SessionState, "handle" | "provider">): boolean {
  try {
    return inputBoxOpen(captureScreen(handle), provider);
  } catch {
    return false; // Not known, so nothing is corrected.
  }
}

function isPaneBusy(handle: string): boolean {
  try {
    return showsBusy(capturePane(handle, 15));
  } catch {
    return false; // No screen to contradict the log.
  }
}

/** NO writes and NO deletes. For many sessions pass one `snapshotTmuxProbe()`, so that tmux and
 * the processes are read once. */
export async function resolveSession(handle: string, probe: TmuxProbe = snapshotTmuxProbe()): Promise<RuntimeSessionState | null> {
  return (await resolveDetail(handle, probe)).state;
}

/** The only one that writes: it deletes the state of a dead session and stores the corrections. */
export async function reconcileSession(handle: string, probe: TmuxProbe = snapshotTmuxProbe()): Promise<RuntimeSessionState | null> {
  const before = readState(handle);
  const detail = await resolveDetail(handle, probe);
  if (detail.dead) {
    if (before && isTmuxAvailable()) deleteSession(before, { cleanup: true });
    return null;
  }
  const { persist, stamp, answered } = detail;
  if (persist) {
    const isMoved = before?.sessionId !== persist.sessionId;
    if (isMoved) await followAsks(persist);
    const written = updateState(persist, () => {
      if (stamp && !sameStamp(stamp, readStateStamp(handle))) return null;
      if (answered) {
        // A dialog that opened since the first look must keep its record.
        if (!sameOpen(answered, readOpenPromptsSync(handle, persist.createdAt))) return null;
        deleteOpenRecords(handle, answered.open);
      }
      return persist;
    });
    if (!written) return answered ? readState(handle) : resolveSession(handle, probe);
    if (before && isMoved) followParentSession(before, persist);
    if (isMoved) recordOriginIfResolved(persist);
  }
  return detail.state;
}

/** `contextLeft` in percent, absent when it is not known. */
type WithContext<T> = T & { contextLeft?: number };

async function withContext<T extends object>(shown: T, session: RuntimeSessionState): Promise<WithContext<T>> {
  const contextLeft = await readContextLeft(session as SessionState);
  return { ...shown, ...(contextLeft !== undefined && { contextLeft }) };
}

/** Undefined when it cannot be read: the status is still right without it. */
async function openPrompt(session: RuntimeSessionState): Promise<PromptView | undefined> {
  if (session.status !== "blocked") return undefined;
  try {
    return await readPromptView(session, captureScreen(session.handle));
  } catch {
    return undefined;
  }
}

const ASKS_MAX = 200;

type Shown = Pick<RuntimeSessionState, "blockReason" | "idleReason" | "notice"> & { status: string };

const asks = ({ status, blockReason, notice }: Shown): string =>
  status !== "blocked" ? "" : clampNotice([blockReason, notice].filter(Boolean).join(": ") || "see `yaco agent capture`", ASKS_MAX);

const limit = ({ idleReason, notice }: Shown): string =>
  idleReason !== "limit" ? "" : clampNotice(notice || "usage limit", ASKS_MAX);

export function renderStatus(resolved: WithContext<RuntimeSessionState>): string {
  const project = resolveProjectForPath(resolved.sessionPath, knownProjects());
  const rows: [string, string | number | undefined][] = [
    ["handle", resolved.handle],
    ["status", resolved.status],
    ["asks", asks(resolved)],
    ["stopped", limit(resolved)],
    ["contextLeft", resolved.contextLeft === undefined ? undefined : `${resolved.contextLeft}%`],
    ["provider", resolved.provider],
    ["pid", resolved.pid > 0 ? resolved.pid : undefined],
    ["sessionId", resolved.sessionId],
    ["path", resolved.sessionPath || undefined],
    ["project", project?.name],
    ["spawnedBy", resolved.spawnedBy],
    ["parentSession", resolved.parentSession],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([label, value]) => `${(label + ":").padEnd(width + 1)}  ${value}`)
    .join("\n");
}

export async function status(name: string, { reconcile = false } = {}): Promise<WithContext<RuntimeSessionState & { prompt?: PromptView }>> {
  validateName(name);
  const resolved = reconcile ? await reconcileSession(name) : await resolveSession(name);
  if (!resolved) {
    throw new CliError(ErrCode.NOT_FOUND, `no live session: ${name}. \`yaco agent history\` lists those that have ended.`);
  }
  const prompt = await openPrompt(resolved);
  return withContext({ ...resolved, ...(prompt && { prompt }) }, resolved);
}

interface ListOptions {
  all?: boolean;
  path?: string;
  /** The sessions that this one started, in each folder. */
  childrenOf?: string;
  /** Also delete dead sessions and store corrections. Without it `list` only reads. */
  reconcile?: boolean;
}

/** The project is only a label here: a damaged list of them must not hide the sessions. */
function knownProjects(): ProjectRef[] {
  try {
    return readProjects();
  } catch {
    return [];
  }
}

/** A live session outside of all projects still gets a row. */
function deriveProject(sessionPath: string, projects: ProjectRef[]): ProjectRef {
  return resolveProjectForPath(sessionPath, projects)
    ?? { name: basename(sessionPath) || sessionPath, path: sessionPath };
}

const allStates = () => listStateHandles().map(h => readState(h)).filter(Boolean) as SessionState[];

function childrenOf(handle: string): SessionState[] {
  validateName(handle);
  const lead = readState(handle);
  if (!lead) throw noSession(handle);
  return allStates().filter((session) => isParentOf(lead, session));
}

/** `background` is there only for an idle child, and absent when nobody knows it. */
type ListRow = WithContext<AgentSessionRow> & { background?: BackgroundCount };

async function withBackground(row: ListRow, session: RuntimeSessionState): Promise<ListRow> {
  if (session.status !== "idle") return row;
  try {
    const { background, answer, answeredAt = NaN } = await readLastTurn(session as SessionState);
    // No hook told of the end of this turn, so its time in the state is the time of this look. An
    // older answer is from before a resume.
    const isMissed = !row.notice && answer !== null && answeredAt >= Date.parse(session.createdAt);
    return {
      ...row,
      ...(background && { background }),
      ...(isMissed && { notice: clampClosing(answer), statusEnteredAt: new Date(answeredAt).toISOString() }),
    };
  } catch {
    return row; // Not known, as `contextLeft`: a log that cannot be read must not hide the children.
  }
}

export async function list(options: ListOptions = {}): Promise<ListRow[]> {
  const filterPath = options.path ?? (options.all ? undefined : process.cwd());
  const sessions = options.childrenOf !== undefined ? childrenOf(options.childrenOf)
    : filterPath ? listByPath(filterPath) : allStates();

  const probe = snapshotTmuxProbe();

  // Only here. A `list` on the wrong tmux socket sees every session as dead.
  if (options.reconcile) {
    for (const session of sessions) {
      if (session.status !== "crashed" && confirmedDead(probe.alive(session.handle), session)) {
        deleteSession(session, { cleanup: true });
      }
    }
    if (isTmuxAvailable()) cleanupOrphans();
  }

  const liveSessions = sessions.filter(
    s => s.status === "crashed" || !confirmedDead(probe.alive(s.handle), s),
  );

  const projects = knownProjects();
  const rows: Promise<ListRow>[] = [];
  for (const session of liveSessions) {
    const resolved = options.reconcile
      ? await reconcileSession(session.handle, probe)
      : await resolveSession(session.handle, probe);
    if (!resolved) continue;
    const row = toSessionRow(resolved, deriveProject(resolved.sessionPath, projects));
    if (!row) continue;
    const shown: Promise<ListRow> = options.reconcile ? Promise.resolve(row) : withContext(row, resolved);
    rows.push(options.childrenOf === undefined ? shown : shown.then((it) => withBackground(it, resolved)));
  }

  return Promise.all(rows);
}

/** Only for a person: the rows of `--json` are all agents. */
export function listUnmanaged(rows: AgentSessionRow[]): UnmanagedRow[] {
  const agents = new Set(rows.map(({ name }) => name));
  const projects = knownProjects();
  return listTmuxSessions()
    .filter(({ name, hidden }) => !hidden && !agents.has(name) && !existsSync(join(shellSessionsDir(), `${name}.json`)))
    .map(({ name, path }) => ({ name, project: deriveProject(path, projects).name }));
}

interface UnmanagedRow {
  name: string;
  project: string;
}

export function renderList(rows: WithContext<AgentSessionRow>[], unmanaged: UnmanagedRow[] = []): string {
  if (rows.length === 0 && unmanaged.length === 0) {
    const lines: string[] = ["No active sessions.", "", "Health:"];
    lines.push(`  tmux: ${isTmuxAvailable() ? "ok" : "not found"}`);
    for (const provider of listProviders()) {
      lines.push(`  ${provider.id}: ${which(provider.executable) ? "ok" : "not found"}`);
    }
    return lines.join("\n");
  }

  const width = Math.max(...rows.map(r => r.project.length));
  return [
    ...rows.map((r) => {
      const context = r.contextLeft === undefined ? "" : `${r.contextLeft}% left`;
      const details = [context, asks(r), limit(r)].filter(Boolean).join("  ");
      return `${r.name.padEnd(30)} ${r.status.padEnd(12)} ${details ? `${r.project.padEnd(width)} ${details}` : r.project}`;
    }),
    ...unmanaged.map(({ name, project }) => `${name.padEnd(30)} ${"not managed".padEnd(12)} ${project}`),
  ].join("\n");
}

const WORDS_MAX = 200;

function backgroundText(background: BackgroundCount | undefined): string {
  if (!background) return "";
  const running = Object.entries(background).map(([kind, count]) => `${count} ${kind}${count === 1 ? "" : "s"}`);
  return running.join(", ") || "nothing runs";
}

export function renderChildren(rows: ListRow[], nowMs = Date.now()): string {
  if (rows.length === 0) return "No live children.";
  return rows.map((row) => {
    const since = row.statusEnteredAt ? relative(Date.parse(row.statusEnteredAt), nowMs) : "";
    const context = row.contextLeft === undefined ? "" : `${row.contextLeft}% left`;
    const details = [since, context, backgroundText(row.background), asks(row), limit(row)].filter(Boolean).join("  ");
    const words = row.status === "idle" && row.idleReason !== "limit" && row.notice ? `\n    ${clampNotice(row.notice, WORDS_MAX)}` : "";
    return `${row.name.padEnd(30)} ${row.status.padEnd(12)} ${details}${words}`;
  }).join("\n");
}
