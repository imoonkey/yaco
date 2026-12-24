import { capturePane, captureScreen, isTmuxAvailable, checkSessionAlive, getAgentPid, isProcessAlive, mayAsk, listTmuxSessions, snapshotTmuxProbe, type TmuxProbe } from "../../lib/core/agent/tmux.ts";
import { isIdle, showsBusy } from "../../lib/core/agent/providers/idle.ts";
import { inputBoxOpen } from "../../lib/core/agent/providers/input-box.ts";
import { deleteOpenRecords, readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import type { OpenPrompts } from "../../lib/core/agent/prompts.ts";
import { readPromptView, type PromptView } from "../../lib/core/agent/prompt-read.ts";
import { blockedOnScreen } from "../../lib/core/agent/asking-screen.ts";
import { asStartupBlock, isStartupBlock, startupScreen } from "../../lib/core/agent/startup-screen.ts";
import { sleepSync } from "../../lib/core/sleep.ts";
import { resolveClaudeLogPath, turnStateFromTranscript, type TranscriptTurnState } from "../../lib/core/agent/providers/output.ts";
import { readContextLeft } from "../../lib/core/agent/providers/context-left.ts";
import { claudeJobOf } from "../../lib/core/agent/claude-job.ts";
import { getProvider, hasProvider, listProviders } from "../../lib/core/agent/providers/index.ts";
import { recordOriginIfResolved } from "../../lib/core/agent/origin.ts";
import { readState, updateState, isStale, deleteSession, hasEnded, cleanupOrphans, listStateHandles, listByPath, statePath } from "../../lib/core/agent/session-state.ts";
import { clampNotice, isResolvedSessionId, validateName, setStatus, PENDING_SESSION_ID, type SessionState, type RuntimeSessionState } from "../../lib/core/agent/model.ts";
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

/** Probe tmux per call — for a command that resolves one session. */
const liveTmuxProbe: TmuxProbe = {
  alive: (handle) => checkSessionAlive(handle),
  agentPid: (handle, preferredCommand) => getAgentPid(handle, preferredCommand),
  mayAsk,
};

function sameStamp(a: StateStamp | null, b: StateStamp | null): boolean {
  return !!a && !!b && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
}

/** Backfill PID/sessionId from the live process tree and local provider files.
 *  PURE: mutates the passed-in `state` object in memory only and returns whether
 *  anything changed. It never touches disk. */
function backfillStateMetadata(state: SessionState, handle: string, probe: TmuxProbe): boolean {
  let changed = false;
  // Preferred process command is the provider executable, which the contract
  // separates from the provider id. Synthetic "unknown" sessions have no
  // adapter, so leave preferredCommand undefined and fall back to pane pid.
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

  const createdMs = state.createdAt ? new Date(state.createdAt).getTime() : undefined;
  // Backfill from provider storage via the adapter. Unregistered providers
  // (e.g. synthesized "unknown") have no adapter, so they stay pending.
  const resolved = hasProvider(state.provider)
    ? getProvider(state.provider).sessionId.resolve({
        pid: state.pid,
        sessionCreatedMs: createdMs,
        sessionPath: state.sessionPath,
      })
    : null;

  if (resolved) {
    state.sessionId = resolved.sessionId;
    changed = true;
  } else if (!state.sessionId) {
    state.sessionId = PENDING_SESSION_ID;
    changed = true;
  }

  return changed;
}

/** Synthesize a minimal state for sessions with no state file */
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

/** A session is only safe to GC when tmux reports it gone AND its recorded
 *  process is no longer running. `tmux has-session` is socket-scoped: a caller
 *  whose $TMUX points at the wrong tmux server sees every live session as dead
 *  and would otherwise wipe all their state files. The PID check is global and
 *  authoritative — a live process means the session is alive on some socket. In a tmux
 *  session that yaco did not start, only the process counts. */
export function confirmedDead(tmuxAlive: boolean | null, state: Pick<SessionState, "pid" | "pane"> | null): boolean {
  if (state && hasEnded(state)) return true;
  if (tmuxAlive !== false) return false; // alive or uncertain → never delete
  return !isProcessAlive(state?.pid);
}

/** A resolved runtime view plus the persistence intents a mutating caller would
 *  act on. `dead` means the session is confirmed gone (GC candidate). When not
 *  dead, `state` is the runtime view to display; `persist` holds the state value
 *  the reconcile path should write when a backfill or capture correction drifted
 *  from disk (null = nothing to persist). */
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

/** Pure core of resolution — NO writes, NO deletes. Reads the state file, checks
 *  liveness for the dead/GC verdict, backfills metadata in memory, and (for a
 *  stale or missing status) captures the pane to derive a display status. The
 *  returned `persist` describes what a mutating caller could write; the pure
 *  callers ignore it. */
async function resolveDetail(handle: string, probe: TmuxProbe): Promise<ResolveDetail> {
  // Liveness. tmux has-session is socket-scoped, so a session is only dead when
  // tmux says gone AND the recorded process is gone (see confirmedDead).
  const tmuxAlive = probe.alive(handle);
  const initialStamp = readStateStamp(handle);
  const state = readState(handle);
  const stamp = state ? initialStamp ?? readStateStamp(handle) : null;
  // A `crashed` tombstone is dead-but-retained: the app must observe the crash
  // and the user must act before it can be cleared. Short-circuit BEFORE the
  // confirmedDead GC verdict so `list --reconcile` / `status --reconcile` never
  // erase it. Only an explicit `yaco agent kill` deletes it.
  if (state?.status === "crashed") {
    return { dead: false, state, persist: null, stamp };
  }
  if (confirmedDead(tmuxAlive, state)) {
    return { dead: true, state: null, persist: null, stamp };
  }
  // tmuxAlive === null, or process still alive on another socket → continue.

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
    // No hook comes when the user denies a request in the terminal, and the log can
    // call a session idle while a subagent asks. Only the screen shows a closed dialog.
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
    return { dead: false, state: corrected, persist: corrected, stamp, answered: before };
  }

  const asking = state.status === "processing" && probe.mayAsk(handle) ? lostBlock(state) : null;
  if (asking) return { dead: false, state: asking, persist: asking, stamp };

  const ts = state.status === "processing" ? await turnStateFromTranscript(state) : null;
  // Claude logs a `/compact` only when it is done: until then the log ends with the
  // turn before it, and only the screen shows the work.
  if (ts?.status === "idle" && isPaneBusy(handle)) return asRecorded;
  // Without an answer of the log, the screen decides.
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

/** PURE read-only resolver — the single source of truth for runtime state.
 *  Used by `list` (default), `status`, `whoami`, and all polling callers.
 *  Returns the resolved runtime view, or null when the session is confirmed
 *  dead/not found. Performs NO writes and NO deletes: it never persists status
 *  corrections nor GCs tombstones. A caller that resolves many sessions passes
 *  one `snapshotTmuxProbe()` so tmux and ps run once, not once per session. */
export async function resolveSession(handle: string, probe: TmuxProbe = liveTmuxProbe): Promise<RuntimeSessionState | null> {
  return (await resolveDetail(handle, probe)).state;
}

/** MUTATING reconcile wrapper — the only resolver that writes. It runs the pure
 *  `resolveDetail`, then: GCs a confirmed-dead session's state file (gated on
 *  `confirmedDead` inside resolveDetail), and persists any backfill / stale
 *  status correction the pure pass computed. Used by `list --reconcile` and the
 *  app server's 60s reconcile loop. */
export async function reconcileSession(handle: string, probe: TmuxProbe = liveTmuxProbe): Promise<RuntimeSessionState | null> {
  const before = readState(handle);
  const detail = await resolveDetail(handle, probe);
  if (detail.dead) {
    if (before && isTmuxAvailable()) deleteSession(before, { cleanup: true });
    return null;
  }
  const { persist, stamp, answered } = detail;
  if (persist) {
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
    if (before?.sessionId !== persist.sessionId) {
      recordOriginIfResolved(persist);
    }
  }
  return detail.state;
}

/** `contextLeft` in percent, absent when it is not known. */
type WithContext<T> = T & { contextLeft?: number };

async function withContext<T extends object>(shown: T, session: RuntimeSessionState): Promise<WithContext<T>> {
  const contextLeft = await readContextLeft(session as SessionState);
  return { ...shown, ...(contextLeft !== undefined && { contextLeft }) };
}

/** What a blocked session asks, as Chat shows it. Undefined when it cannot be read: the
 *  status is still right without it. */
async function openPrompt(session: RuntimeSessionState): Promise<PromptView | undefined> {
  if (session.status !== "blocked") return undefined;
  try {
    return await readPromptView(session, captureScreen(session.handle));
  } catch {
    return undefined;
  }
}

const ASKS_MAX = 200;

/** What a blocked session waits for, on one line; empty for each other session. */
const asks = ({ status, blockReason, notice }: Pick<RuntimeSessionState, "blockReason" | "notice"> & { status: string }): string =>
  status !== "blocked" ? "" : clampNotice([blockReason, notice].filter(Boolean).join(": ") || "see `yaco agent capture`", ASKS_MAX);

/** Render the resolved runtime state as a labeled detail block for text mode.
 *  Text-only enrichment: `project` is derived from `sessionPath` + the registry
 *  here, for display, and never enters the `--json` runtime-state record. */
export function renderStatus(resolved: WithContext<RuntimeSessionState>): string {
  const project = resolveProjectForPath(resolved.sessionPath, readProjects());
  const rows: [string, string | number | undefined][] = [
    ["handle", resolved.handle],
    ["status", resolved.status],
    ["asks", asks(resolved)],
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

/** Inspect a single session by handle. Single source for `yaco agent status
 *  <name>`. The collection view lives in `list()`. PURE read by default —
 *  `--reconcile` opts into the mutating resolver (persist corrections + GC). */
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
  /** When true, perform the mutating pass: GC confirmed-dead tombstones, persist
   *  stale-status corrections, and clean up orphan breadcrumbs. Default false:
   *  `list` is a pure read that filters dead sessions out without deleting. */
  reconcile?: boolean;
}

/** Unregistered session paths still deserve a row — fall back to the path's
 *  basename so `yaco agent list` never hides a live session. */
function deriveProject(sessionPath: string, projects: ProjectRef[]): ProjectRef {
  return resolveProjectForPath(sessionPath, projects)
    ?? { name: basename(sessionPath) || sessionPath, path: sessionPath };
}

/** List live sessions as shared projection rows. Source for `yaco agent list`.
 *  Default scope is the cwd subtree; `--all` spans every project; `--path`
 *  scopes to an explicit subtree.
 *
 *  PURE READ by default: enumerates state files, resolves each session
 *  read-only (`resolveSession`), filters confirmed-dead sessions OUT of the
 *  returned rows, and never deletes their files or persists corrections.
 *
 *  `--reconcile` is the single mutation point: it GCs confirmed-dead tombstones,
 *  cleans orphan breadcrumbs, and persists stale-status / backfill corrections
 *  via `reconcileSession`. The app server's 60s loop is the intended caller; its rows
 *  have no `contextLeft`, which that loop does not use. */
export async function list(options: ListOptions = {}): Promise<WithContext<AgentSessionRow>[]> {
  const filterPath = options.path ?? (options.all ? undefined : process.cwd());
  const sessions = filterPath
    ? listByPath(filterPath)
    : listStateHandles().map(h => readState(h)).filter(Boolean) as SessionState[];

  // One tmux + ps read serves the dead-filter and every resolver below.
  const probe = snapshotTmuxProbe();

  // GC + orphan cleanup ONLY in the mutating path. The PID guard makes
  // deletion socket-safe: a `list` run on the wrong tmux socket sees every
  // session as dead via has-session, but must not wipe state for live processes.
  if (options.reconcile) {
    for (const session of sessions) {
      // Never GC a crashed tombstone — it is dead-but-retained until observed.
      if (session.status !== "crashed" && confirmedDead(probe.alive(session.handle), session)) {
        deleteSession(session, { cleanup: true });
      }
    }
    if (isTmuxAvailable()) cleanupOrphans();
  }

  // Filter confirmed-dead sessions out of the view (keep anything not confirmed
  // dead). A crashed tombstone is dead-but-retained, so it always survives the
  // filter. The pure path does this WITHOUT deleting their files.
  const liveSessions = sessions.filter(
    s => s.status === "crashed" || !confirmedDead(probe.alive(s.handle), s),
  );

  const projects = readProjects();
  const rows: Promise<WithContext<AgentSessionRow>>[] = [];
  for (const session of liveSessions) {
    const resolved = options.reconcile
      ? await reconcileSession(session.handle, probe)
      : await resolveSession(session.handle, probe);
    if (!resolved) continue;
    const row = toSessionRow(resolved, deriveProject(resolved.sessionPath, projects));
    if (row) rows.push(options.reconcile ? Promise.resolve(row) : withContext(row, resolved));
  }

  return Promise.all(rows);
}

/** The tmux sessions that are neither an agent nor a shell of the app. Only for a person:
 *  the rows of `--json` are all agents. */
export function listUnmanaged(rows: AgentSessionRow[]): UnmanagedRow[] {
  const agents = new Set(rows.map(({ name }) => name));
  const projects = readProjects();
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
    // Health check mode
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
      const details = [context, asks(r)].filter(Boolean).join("  ");
      return `${r.name.padEnd(30)} ${r.status.padEnd(12)} ${details ? `${r.project.padEnd(width)} ${details}` : r.project}`;
    }),
    ...unmanaged.map(({ name, project }) => `${name.padEnd(30)} ${"not managed".padEnd(12)} ${project}`),
  ].join("\n");
}
