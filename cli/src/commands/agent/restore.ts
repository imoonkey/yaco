/** -> See: `doc/main/cli/lifecycle.md#lost-sessions` */
import { existsSync, mkdirSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import { markAgentMessage } from "../../lib/core/agent/agent-message.ts";
import {
  dropLost, isLost, isPastStartup, liveOwner, moveToLost, readAllLost, readLost, restoreLockPath, saveLost, type LostSession,
} from "../../lib/core/agent/lost-sessions.ts";
import { APP_SENDER, clampNotice, isResolvedSessionId, resolveName, setStatus, validateName, type SessionState } from "../../lib/core/agent/model.ts";
import { readProcesses, writtenFiles } from "../../lib/core/agent/processes.ts";
import { getProvider, hasProvider } from "../../lib/core/agent/providers/index.ts";
import { readLastTurn } from "../../lib/core/agent/providers/last-turn.ts";
import { readState, updateState, withStateLock, writeState } from "../../lib/core/agent/session-state.ts";
import { checkSessionAlive, hasSession, isBeforeBoot } from "../../lib/core/agent/tmux.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { withLock } from "../../lib/core/task/lock.ts";
import { which } from "../../lib/core/which.ts";
import { start } from "./start.ts";

const RESUMED = "The terminal or the machine went down, and yaco resumed this session. Its background commands and timers are gone. ";
const GO_ON = `${RESUMED}Check the state of your work first, then go on with what is still open. If it was complete, do nothing.`;
const ASK_AGAIN = `${RESUMED}Your open question or permission request got no answer. Ask it again if you still need it.`;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** The wrappers of one crash end within this time. */
const SETTLE_MS = 10_000;
/** A file that no wrapper moved is found by a reconcile, up to a minute later. */
const SAME_CRASH_MS = 2 * 60_000;
const TRIES = 3;
const TRIES_WINDOW_MS = 6 * HOUR_MS;
const MIN_AVAILABLE = 0.1;

export interface RestoreOutcome {
  handle: string;
  result: "restored" | "would restore" | "waits" | "not restored";
  messaged?: true;
  reason?: string;
}

export interface RestoreOptions {
  dryRun?: boolean;
  /** Of the app server: nobody asked, so it has more limits. */
  auto?: boolean;
}

interface Refusal {
  reason: string;
  /** It can be over at the next pass. */
  isTemporary?: true;
}

const age = (time: string): number => Date.now() - Date.parse(time);

export async function restore(names: readonly string[], { dryRun = false, auto = false }: RestoreOptions = {}): Promise<RestoreOutcome[]> {
  names.forEach(validateName);
  mkdirSync(dirname(restoreLockPath()), { recursive: true, mode: 0o700 });
  return withLock(restoreLockPath(), async () => {
    const sessions = auto ? await settled() : names.length > 0 ? names.flatMap((name) => named(name, dryRun)) : readAllLost();
    const queue = await Promise.all(sessions.map(async (session) => ({ session: await withLastMode(session), message: await messageFor(session) })));
    queue.sort((a, b) => Number(b.message !== null) - Number(a.message !== null)
      || (b.session.statusEnteredAt ?? "").localeCompare(a.session.statusEnteredAt ?? ""));
    const outcomes: RestoreOutcome[] = [];
    for (const { session, message } of queue) outcomes.push(restoreOne(session, message, { dryRun, auto }));
    return outcomes;
  }, { timeoutMs: 0, command: "yaco agent restore" });
}

/** Also one that shows as crashed. */
function named(name: string, dryRun: boolean): LostSession[] {
  const crashed = readState(name);
  if (crashed?.status === "crashed" && isResolvedSessionId(crashed.sessionId)) {
    if (dryRun) return [{ ...crashed, lostAt: crashed.statusEnteredAt ?? crashed.createdAt }];
    moveToLost(crashed);
    return [readLost(crashed.sessionId)!];
  }
  const lost = readAllLost().filter(({ handle }) => handle === name);
  if (lost.length === 0) throw new CliError(ErrCode.NOT_FOUND, `no lost or crashed session: ${name}. \`yaco agent history\` lists those that have ended`);
  return lost;
}

/** What was lost in the last day, once each file of that crash is there. */
async function settled(): Promise<LostSession[]> {
  await sleep(Math.max(0, ...readAllLost().map(({ lostAt }) => SETTLE_MS - age(lostAt))));
  const all = readAllLost().filter(({ lostAt }) => age(lostAt) < DAY_MS);
  return all.flatMap((session) => {
    if (session.wasAlone !== undefined || wentWithMachine(session)) return session;
    const isSameCrash = (other: LostSession) => other !== session && other.createdAt < session.lostAt && session.createdAt < other.lostAt
      && Math.abs(Date.parse(other.lostAt) - Date.parse(session.lostAt)) < SAME_CRASH_MS;
    // Written now, because the others leave as they come back.
    return saveLost({ ...session, wasAlone: !all.some(isSameCrash) }) ?? [];
  });
}

const SHUTDOWN_MS = 2 * 60_000;

/** A shutdown can end the wrapper, which moves the file, some time before the boot. */
const wentWithMachine = ({ createdAt, lostAt }: LostSession): boolean => isBeforeBoot(createdAt) && !isBeforeBoot(lostAt, SHUTDOWN_MS);

/** From the most limits to none. */
const MODES = ["plan", "dontAsk", "default", "acceptEdits", "auto", "bypassPermissions"];

/** The user can change it after the last hook, and an agent after the last prompt, which is in the log.
 * Nothing tells which one was later, so the one with more limits counts. */
async function withLastMode(session: LostSession): Promise<LostSession> {
  if (!hasProvider(session.provider)) return session;
  const logged = await getProvider(session.provider).command.loggedPermissionMode?.(session).catch(() => null);
  const known = [logged, session.permissionMode].filter((mode) => typeof mode === "string");
  return { ...session, permissionMode: known.sort((a, b) => MODES.indexOf(a) - MODES.indexOf(b))[0] };
}

async function messageFor(session: LostSession): Promise<string | null> {
  const { status, blockReason, statusEnteredAt, createdAt } = session;
  if (age(statusEnteredAt ?? createdAt) > DAY_MS) return null;
  if (status === "blocked") return blockReason === "permission" || blockReason === "question" ? ASK_AGAIN : null;
  // A `/compact` of the user is no work.
  return (status === "processing" && !session.beforeCompact) || (status === "idle" && await hadBackgroundWork(session)) ? GO_ON : null;
}

async function hadBackgroundWork(session: LostSession): Promise<boolean> {
  try {
    return Object.keys((await readLastTurn(session)).background ?? {}).length > 0;
  } catch {
    return false; // One log that cannot be read must not stop the others.
  }
}

const recentTries = ({ restoredAt = [] }: LostSession): string[] => restoredAt.filter((time) => age(time) < TRIES_WINDOW_MS);

const flagsOf = ({ provider, startFlags, permissionMode }: LostSession): string[] | null =>
  startFlags ? getProvider(provider).command.flagsForRestore(startFlags, permissionMode) : null;

const commandFor = ({ provider, sessionId, handle }: LostSession): string => `yaco agent start ${provider} --resume ${sessionId} -n ${handle}`;

/** Null when the processes cannot be read. */
function providerProcess({ provider, sessionId }: LostSession): number | undefined | null {
  const { executable, sessionId: ids } = getProvider(provider);
  const processes = readProcesses();
  const isOpenIn = (pid: number): boolean => {
    const held = ids.resolve(pid);
    // Codex with two conversations names none of them.
    return held === null ? writtenFiles(pid).some((path) => path.includes(sessionId)) : held === sessionId;
  };
  return processes.length === 0 ? null : processes.find(({ pid, command }) => command.split("/").at(-1) === executable && isOpenIn(pid))?.pid;
}

function refusalOf(session: LostSession, auto: boolean): Refusal | null {
  const { provider, sessionPath } = session;
  if (auto && session.wasAlone) return { reason: "it was the only session of its tmux server, so yaco cannot tell a crash from an end by hand" };
  if (!hasProvider(provider)) return { reason: `yaco does not know its agent: ${provider}` };
  if (!which(getProvider(provider).executable)) return { reason: `${getProvider(provider).executable} is not on the PATH`, isTemporary: true };
  if (!existsSync(sessionPath)) return { reason: `its folder is gone: ${sessionPath}` };
  if (!flagsOf(session)) return { reason: `yaco does not know the permissions that it had. Start it with those that you want: ${commandFor(session)}` };
  if (auto && recentTries(session).length >= TRIES) return { reason: `${TRIES} starts in ${TRIES_WINDOW_MS / HOUR_MS} hours did not last` };
  const pid = providerProcess(session);
  if (pid === null) return { reason: "yaco cannot read the processes of the machine", isTemporary: true };
  if (pid !== undefined) return { reason: `its conversation is open in process ${pid}`, isTemporary: true };
  if (checkSessionAlive(session.handle) !== false) return { reason: "a terminal with its name is open, or tmux does not answer", isTemporary: true };
  // Elsewhere `freemem` leaves out the memory that the system can take back.
  if (process.platform === "linux" && freemem() < MIN_AVAILABLE * totalmem()) return { reason: "not enough memory is available", isTemporary: true };
  return null;
}

function restoreOne(session: LostSession, message: string | null, { dryRun, auto }: Required<RestoreOptions>): RestoreOutcome {
  const { handle, sessionId, provider } = session;
  const messaged = message !== null ? { messaged: true as const } : {};
  const owner = liveOwner(sessionId);
  if (owner) return { handle, result: "waits", reason: `"${owner.handle}" has its conversation` };
  if (!dryRun && !isLost(sessionId)) return { handle, result: "not restored", reason: "somebody ended it" };
  const refusal = refusalOf(session, auto);
  if (dryRun) return refusal ? { handle, result: "not restored", reason: refusal.reason } : { handle, result: "would restore", ...messaged };
  if (refusal) {
    if (refusal.isTemporary && age(session.lostAt) < HOUR_MS) return { handle, result: "waits", reason: refusal.reason };
    if (auto) showAsCrashed(session, refusal.reason);
    return { handle, result: "not restored", reason: refusal.reason };
  }
  const tried = { ...session, restoredAt: [...recentTries(session), new Date().toISOString()] };
  const prompt = message === null ? [] : [markAgentMessage({ from: APP_SENDER, text: message })];
  try {
    const started = start(provider, ["--resume", sessionId, "--name", handle, ...prompt, ...flagsOf(session)!], tried);
    keepShown(started, session);
    return isPastStartup(started) ? { handle: started.handle, result: "restored", ...messaged }
      : { handle: started.handle, result: "waits", reason: "it waits for you at its first screen" };
  } catch (error) {
    return { handle, result: "not restored", reason: isLost(sessionId) ? (error as Error).message : "somebody ended it" };
  }
}

/** Without it an unread answer leaves the bell, and a session at its limit does not go on with the others. */
function keepShown(started: SessionState, { status, statusEnteredAt, notice, idleReason, userAt }: LostSession): void {
  updateState(started, (current) => ({
    ...current,
    userAt: current.userAt ?? userAt,
    ...(current.status === "idle" && status === "idle" && { statusEnteredAt, notice, idleReason }),
  }));
}

function showAsCrashed(session: LostSession, reason: string): void {
  const byHand = refusalOf(session, false);
  const { lostAt: _, wasAlone: __, ...state } = session;
  const isTaken = (name: string): boolean => readState(name) !== null || hasSession(name);
  const handle = resolveName(session.handle, isTaken);
  const wayBack = !byHand || byHand.isTemporary ? `. To resume it: \`yaco agent restore ${handle}\`` : "";
  setStatus(state, "crashed");
  // Under the lock of a start. When one took the name meanwhile, the next pass finds another.
  withSendLockSync(handle, "yaco agent restore", () => {
    if (isTaken(handle)) return;
    withStateLock(handle, () => writeState({ ...state, handle, notice: clampNotice(`Not restored: ${reason}${wayBack}`) }));
    dropLost(session.sessionId);
  });
}

export function renderRestore(outcomes: readonly RestoreOutcome[]): string {
  if (outcomes.length === 0) return "No lost sessions.\n";
  return outcomes.map(({ handle, result, messaged, reason }) =>
    `${handle.padEnd(30)} ${result}${messaged ? ", with a message about its open work" : ""}${reason ? `: ${reason}` : ""}\n`).join("");
}
