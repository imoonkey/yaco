/** Pure: the app calls it in its hot path, so nothing here may look at tmux or the disk. */
import { normalize, sep } from "node:path";
import { clampNotice } from "./model.ts";
import type { BlockReason, IdleReason, SessionQuestion, SessionStatus, SpawnedBy } from "./model.ts";

export interface ProjectRef {
  name: string;
  path: string;
}

export interface AgentSessionRow {
  name: string;
  provider: string;
  status: SessionStatus;
  statusEnteredAt?: string;
  exitCode?: number;
  /** Absent when `blocked`: an unknown startup screen. */
  blockReason?: BlockReason;
  idleReason?: IdleReason;
  project: string;
  projectPath: string;
  sessionPath: string;
  sessionId: string;
  pid: number;
  spawnedBy?: SpawnedBy;
  parentSession?: string;
  userAt?: string;
  /** A block can hide it: then both are here. */
  question?: SessionQuestion;
  notice?: string;
}

/** Also raw JSON of a state file. */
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

/** The root stays the root. */
export function normalizeProjectPath(path: string): string {
  const normalized = normalize(path);
  if (normalized === sep) return normalized;
  return normalized.replace(/[\\/]+$/, "");
}

/** Both are normalized. */
function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(root === sep ? sep : root + sep);
}

/** Both are absolute. */
export function isPathDescendantOrEqual(candidatePath: string, rootPath: string): boolean {
  if (!candidatePath || !rootPath) return false;
  return isWithin(normalizeProjectPath(candidatePath), normalizeProjectPath(rootPath));
}

/** The longest path wins. */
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

/** Null without a handle, provider or path, or with another status (`stopped`). */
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
    // Again, because a file that was edited by hand can have any text.
    const notice = clampNotice(state.notice);
    if (notice) row.notice = notice;
  }
  return row;
}
