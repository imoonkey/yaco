/** Pure session → display-row projection.
 *
 *  This is the single state-to-row mapping shared by the CLI `agent list`
 *  command and the app server's hot state-file reads. It is intentionally
 *  pure: no tmux, no filesystem, no liveness resolution. Liveness resolution and
 *  GC (`resolveSession` / `reconcileSession`) stay CLI-only — the app must never
 *  pull them into its hot read path.
 */
import { normalize, sep } from "node:path";
import { clampNotice } from "./model.ts";
import type { BlockReason, IdleReason, SessionQuestion, SessionStatus, SpawnedBy } from "./model.ts";

/** A minimal project reference (name + absolute path). */
export interface ProjectRef {
  name: string;
  path: string;
}

/** Flat, app/CLI-shared display row for one agent session. */
export interface AgentSessionRow {
  name: string;
  provider: string;
  status: SessionStatus;
  /** ISO time the current status was entered — the status-edge generation key. */
  statusEnteredAt?: string;
  /** Agent process exit code. Present iff status === "crashed". */
  exitCode?: number;
  /** Block sub-reason. Only when status === "blocked"; absent there: an unknown startup screen. */
  blockReason?: BlockReason;
  /** Idle sub-reason. Present iff status === "idle" and user-interrupted. */
  idleReason?: IdleReason;
  project: string;
  projectPath: string;
  sessionPath: string;
  sessionId: string;
  pid: number;
  spawnedBy?: SpawnedBy;
  parentSession?: string;
  /** ISO time of the last message of the user. */
  userAt?: string;
  /** What the agent asked while it goes on. A block can hide it: then both are here. */
  question?: SessionQuestion;
  /** Transient line-2 content for the current attention state (sanitized + clamped). */
  notice?: string;
}

/** Loose shape accepted by the projection: persisted SessionState, runtime
 *  RuntimeSessionState, and raw parsed state-file JSON all satisfy it. */
export interface ProjectableSessionState {
  handle: string;
  provider: string;
  sessionPath: string;
  pid: number;
  sessionId: string;
  status: string;
  statusEnteredAt?: string;
  exitCode?: number;
  blockReason?: string;
  idleReason?: string;
  spawnedBy?: string;
  parentSession?: string;
  userAt?: string;
  notice?: string;
  turn?: { question?: { text?: unknown; at?: unknown } };
}

const VALID_STATUSES = new Set<string>(["starting", "idle", "processing", "blocked", "crashed"]);
const VALID_BLOCK_REASONS = new Set<string>(["permission", "question", "trust"]);
const VALID_SPAWNED_BY = new Set<string>(["user:web", "user:terminal", "agent"]);

/** Drop trailing separators so prefix comparisons are stable. Root stays root. */
export function normalizeProjectPath(path: string): string {
  const normalized = normalize(path);
  if (normalized === sep) return normalized;
  return normalized.replace(/[\\/]+$/, "");
}

/** `path` is `root` or below it. Both are normalized. */
function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(root === sep ? sep : root + sep);
}

/** True when `candidatePath` is `rootPath` or a descendant of it. Both are absolute. */
export function isPathDescendantOrEqual(candidatePath: string, rootPath: string): boolean {
  if (!candidatePath || !rootPath) return false;
  return isWithin(normalizeProjectPath(candidatePath), normalizeProjectPath(rootPath));
}

/** Longest-prefix project owning `sessionPath`, or null when none matches. */
export function resolveProjectForPath(
  sessionPath: string,
  projects: ProjectRef[],
): ProjectRef | null {
  if (!sessionPath) return null;
  const path = normalizeProjectPath(sessionPath);
  let match: ProjectRef | null = null;
  let matchRoot = "";
  for (const project of projects) {
    if (!project.path) continue;
    const root = normalizeProjectPath(project.path);
    if (root.length > matchRoot.length && isWithin(path, root)) {
      match = project;
      matchRoot = root;
    }
  }
  return match;
}

/** Project one session state into a display row under the given project.
 *  Returns null when the state can't form a valid row: missing handle,
 *  provider, or sessionPath, or an unrecognized (e.g. "stopped") status.
 *  Lineage (spawnedBy/parentSession) is passed through only when valid. */
export function toSessionRow(
  state: ProjectableSessionState,
  project: ProjectRef,
): AgentSessionRow | null {
  if (typeof state.handle !== "string" || !state.handle) return null;
  if (typeof state.provider !== "string" || !state.provider) return null;
  if (typeof state.sessionPath !== "string" || !state.sessionPath) return null;
  if (!VALID_STATUSES.has(state.status)) return null;

  const row: AgentSessionRow = {
    name: state.handle,
    provider: state.provider,
    status: state.status as SessionStatus,
    project: project.name,
    projectPath: normalizeProjectPath(project.path),
    sessionPath: normalizeProjectPath(state.sessionPath),
    sessionId: typeof state.sessionId === "string" ? state.sessionId : "",
    pid: typeof state.pid === "number" ? state.pid : 0,
  };
  if (typeof state.spawnedBy === "string" && VALID_SPAWNED_BY.has(state.spawnedBy)) {
    row.spawnedBy = state.spawnedBy as SpawnedBy;
  }
  if (typeof state.statusEnteredAt === "string" && state.statusEnteredAt) {
    row.statusEnteredAt = state.statusEnteredAt;
  }
  if (state.status === "crashed" && typeof state.exitCode === "number") {
    row.exitCode = state.exitCode;
  }
  if (
    state.status === "blocked" &&
    typeof state.blockReason === "string" &&
    VALID_BLOCK_REASONS.has(state.blockReason)
  ) {
    row.blockReason = state.blockReason as BlockReason;
  }
  if (state.status === "idle" && state.idleReason === "interrupted") {
    row.idleReason = state.idleReason;
  }
  const { text, at } = state.turn?.question ?? {};
  if ((state.status === "processing" || state.status === "blocked") && typeof text === "string" && typeof at === "string") {
    row.question = { text: clampNotice(text), at };
  }
  if (typeof state.parentSession === "string" && state.parentSession) {
    row.parentSession = state.parentSession;
  }
  if (typeof state.userAt === "string" && state.userAt) row.userAt = state.userAt;
  if (typeof state.notice === "string" && state.notice) {
    // Defensive clamp at the boundary: the state file is YACO-owned and already
    // clamped at capture, but re-sanitize so a hand-edited/legacy file can never
    // leak an oversized or control-laden notice into the app projection.
    const notice = clampNotice(state.notice);
    if (notice) row.notice = notice;
  }
  return row;
}
