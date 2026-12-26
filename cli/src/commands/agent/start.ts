import { sendKeysWhenInputEmpty, withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import {
  capturePane,
  captureScreen,
  createSession,
  getAgentPid,
  hasSession,
  isAgentRunning,
  checkSessionAlive,
  sendRawKeys,
  startOscColorQueryResponder,
} from "../../lib/core/agent/tmux.ts";
import { getProvider } from "../../lib/core/agent/providers/index.ts";
import { extractResume, startFlagsOf, stripNameFlag, stripResume } from "../../lib/core/agent/providers/args.ts";
import { isIdle } from "../../lib/core/agent/providers/idle.ts";
import { isInputEmpty } from "../../lib/core/agent/providers/input-box.ts";
import type { StartupInterstitial, TuiProvider } from "../../lib/core/agent/providers/types.ts";
import {
  buildDefaultSessionName,
  extractName,
  isResolvedSessionId,
  isValidSessionHandle,
  resolveName,
  setStatus,
  stripAnsi,
  validateName,
  PENDING_SESSION_ID,
  type SessionState,
  type SpawnedBy,
} from "../../lib/core/agent/model.ts";
import { deletePrompts } from "../../lib/core/agent/prompt-store.ts";
import { ensureHooks, buildWrappedCommand } from "../../lib/core/agent/lifecycle.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { which } from "../../lib/core/which.ts";
import { claimConversation, dropIfBack, keepIfLost, type LostSession } from "../../lib/core/agent/lost-sessions.ts";
import { inboxArgs } from "../../lib/core/agent/inbox.ts";
import { recordOriginIfResolved } from "../../lib/core/agent/origin.ts";
import {
  deleteSession,
  followSession,
  readExitReport,
  readState,
  updateState,
  withStateLock,
  writeState,
  listStateHandles,
  resolveRenamedHandle,
  type ExitReport,
} from "../../lib/core/agent/session-state.ts";
import { callingAgent, type CallingAgent } from "../../lib/core/agent/whoami.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

const READY_TIMEOUT_MS = 30000;
const POLL_MS = 200;
const STABLE_IDLE_MS = 1000;
/** Codex shows an empty composer before it runs the prompt, and holds what is typed there until
 * the turn is over. The hook of the turn comes long before this. */
const PROMPT_IDLE_MS = 10_000;
const SID_POLL_TIMEOUT_MS = 3000;
const SID_POLL_MS = 200;

function sessionIdPriority(sessionId: string): number {
  if (!sessionId) return 0;
  if (sessionId === PENDING_SESSION_ID) return 1;
  return 2;
}

type SessionKey = Pick<SessionState, "handle" | "createdAt">;

/** The session under a new name, when it has one: a rename changes tmux before the state, and holds
 * the send lock until both have the name. */
function afterRename(session: SessionKey): SessionState | null {
  const moved = withSendLockSync(session.handle, "yaco agent start", () => followSession(session));
  return moved?.handle === session.handle ? null : moved;
}

/** Null when it ended, or another session has its name. */
function findLive(target: SessionKey): SessionState | null {
  const held = followSession(target);
  return held && (hasSession(held.handle) ? held : afterRename(held));
}

function syncStateAfterStart(
  target: SessionKey,
  pid: number | null,
  ready: boolean,
  sessionId: string,
): SessionState | null {
  const session = followSession(target) ?? target;
  const written = updateState(session, (state) => {
    const current = { ...state };
    if (pid !== null && pid > 0) current.pid = pid;
    // Only `starting` to `idle`: the hook decides the rest.
    if (current.status === "starting" && ready) setStatus(current, "idle");
    if (sessionIdPriority(sessionId) > sessionIdPriority(current.sessionId)) current.sessionId = sessionId;
    return JSON.stringify(current) === JSON.stringify(state) ? null : current;
  });
  if (written) return written;
  const current = followSession(target);
  // A rename came before the lock.
  return current && current.handle !== session.handle ? syncStateAfterStart(current, pid, ready, sessionId) : current;
}

type InterstitialOutcome = "none" | "handled" | "blocked";

/** A dialog whose `guard` says no gets NO key: it blocks the session, and `blocked` ends the
 * wait. */
export function handleStartupInterstitial(
  handle: string,
  output: string,
  interstitials: readonly StartupInterstitial[],
  handled: Map<StartupInterstitial, number>,
  sessionPath: string,
  args: readonly string[],
): InterstitialOutcome {
  for (const interstitial of interstitials) {
    const answeredAt = handled.get(interstitial);
    if (answeredAt !== undefined && Date.now() - answeredAt < (interstitial.retryMs ?? Infinity)) continue;
    const match = interstitial.pattern.exec(output);
    if (!match) continue;
    const afterMatch = output.slice(match.index + match[0].length);
    if (interstitial.skipWhenPattern && interstitial.skipWhenPattern.test(afterMatch)) continue;

    const isRefused = interstitial.guard && !interstitial.guard(sessionPath, args);
    // Also a refused one, so that the state is not written at each poll.
    handled.set(interstitial, Date.now());
    if (isRefused) {
      const state = readState(handle);
      if (state) {
        updateState(state, (current) => {
          const blocked = { ...current };
          setStatus(blocked, "blocked", interstitial.blockReason);
          return blocked;
        });
      }
      return "blocked";
    }

    interstitial.keys.forEach((key, i) => {
      if (i > 0 && interstitial.settleMs) sleepSync(interstitial.settleMs);
      sendRawKeys(handle, key);
    });
    return "handled";
  }
  return "none";
}

interface StartupPane {
  handle: string;
  prov: TuiProvider;
  sessionPath: string;
  args: readonly string[];
  createdAt: string;
  /** When each interstitial was last answered. */
  handled: Map<StartupInterstitial, number>;
}

/** False when the session is gone, a dialog blocks it, or time runs out. */
function pollStartup(
  { prov, sessionPath, args, handled, ...target }: StartupPane,
  statusSettled: (status: SessionState["status"]) => boolean,
  screenSettled: (output: string, handle: string) => boolean,
  { stableMs = STABLE_IDLE_MS, isProven = () => false }: { stableMs?: number; isProven?: () => boolean } = {},
): boolean {
  const start = Date.now();
  let settledSince: number | null = null;
  while (Date.now() - start < READY_TIMEOUT_MS) {
    const session = findLive(target);
    if (!session) return false;
    if (statusSettled(session.status)) return true;
    const { handle, createdAt } = session;

    try {
      // Under the lock no other session can take the name between the look and a key.
      const { output, outcome } = withSendLockSync(handle, "yaco agent start", () => {
        if (readState(handle)?.createdAt !== createdAt) return { output: "", outcome: "moved" as const };
        const output = stripAnsi(capturePane(handle, 80, true));
        return { output, outcome: handleStartupInterstitial(handle, output, prov.command.startupInterstitials ?? [], handled, sessionPath, args) };
      });
      if (outcome === "moved") continue;
      if (outcome === "blocked") return false;
      if (outcome === "none" && isProven()) return true;
      if (outcome === "none" && screenSettled(output, handle)) {
        settledSince ??= Date.now();
        if (Date.now() - settledSince >= stableMs) return true;
      } else {
        settledSince = null;
      }
    } catch {
      settledSince = null;
    }
    sleepSync(POLL_MS);
  }
  return false;
}

/** The hook decides; the screen is for startup dialogs, and for a hook that does not come. */
function waitForReady(pane: StartupPane, stableMs: number): boolean {
  return pollStartup(
    pane,
    (status) => status !== "starting",
    (output) => isIdle(output),
    { stableMs },
  );
}

/** The first empty screen can be from before the paste. Until its startup is over, Codex holds an
 * Enter, adds later text to that input, and can open a hooks review. */
function waitForInputTaken(pane: StartupPane): boolean {
  return pollStartup(
    pane,
    (status) => status === "blocked",
    (_output, handle) => isInputEmpty(captureScreen(handle), pane.prov.id),
    { isProven: () => pane.prov.command.ranPostStartInputs?.(pane) ?? false },
  );
}

function waitForSessionId(
  target: SessionKey,
  pid: number,
  prov: TuiProvider,
): string {
  const start = Date.now();
  while (Date.now() - start < SID_POLL_TIMEOUT_MS) {
    const state = followSession(target);
    if (state && isResolvedSessionId(state.sessionId)) return state.sessionId;
    const resolved = prov.sessionId.resolve(pid);
    if (resolved) return resolved;
    if (checkSessionAlive((state ?? target).handle) === false) break;
    sleepSync(SID_POLL_MS);
  }
  return PENDING_SESSION_ID;
}

type Lineage = Pick<SessionState, "parentSession" | "parentCreatedAt" | "parentSessionId"> & { spawnedBy: SpawnedBy };

const childOf = ({ handle, createdAt, sessionId }: Exclude<CallingAgent, "unknown">): Lineage => ({
  spawnedBy: "agent",
  parentSession: handle,
  parentCreatedAt: createdAt,
  ...(isResolvedSessionId(sessionId) ? { parentSessionId: sessionId } : {}),
});

/** The handle can be from before a rename; one that is not valid is ignored. -> See:
 * `doc/main/cli/state-contract.md` */
export function deriveSessionLineage(
  env: NodeJS.ProcessEnv = process.env,
): Lineage {
  const parent = env["YACO_AGENT_HANDLE"]?.trim();
  if (parent && isValidSessionHandle(parent)) {
    // The inherited handle can be that of another session now, so it proves no parent.
    const caller = callingAgent({ env });
    return caller && caller !== "unknown"
      ? childOf(caller)
      : { spawnedBy: "agent", parentSession: resolveRenamedHandle(parent) };
  }
  const marker = env["YACO_AGENT_SPAWNED_BY"];
  if (marker === "user:web" || marker === "schedule") return { spawnedBy: marker };
  const caller = callingAgent({ env });
  if (caller && caller !== "unknown" && readState(caller.handle)?.pane) {
    return childOf(caller);
  }
  return { spawnedBy: "user:terminal" };
}

export function resolveStartHandle(
  provider: string,
  args: string[],
  existingHandles: readonly string[],
  hasLiveSession: (handle: string) => boolean,
): string {
  const requestedName = extractName(args);
  if (!requestedName) {
    return buildDefaultSessionName(provider);
  }

  validateName(requestedName);
  return resolveName(
    requestedName,
    (handle) => hasLiveSession(handle) || existingHandles.includes(handle),
  );
}

export function hasPrompt(args: readonly string[], valueFlags: readonly string[]): boolean {
  return args.some((arg, i) => !arg.startsWith("-") && !valueFlags.includes(args[i - 1] ?? ""));
}

/** False when the provider did not take one, so the session is not ready for a message. */
function submitPostStartInputs(pane: StartupPane, inputs: readonly string[]): boolean {
  for (const input of inputs) {
    // A rename types the new title itself.
    if (findLive(pane)?.handle === pane.handle) {
      sendKeysWhenInputEmpty({ handle: pane.handle, provider: pane.prov.id, createdAt: pane.createdAt }, input);
    }
    if (!waitForInputTaken(pane)) return false;
  }
  return true;
}

/** Validated first: a raw handle must not reach a shell. A `crashed` state stays until a kill,
 * because somebody must see the crash. */
export function reclaimRequestedHandleIfDead(requestedHandle: string): void {
  validateName(requestedHandle);
  const existingState = readState(requestedHandle);
  if (existingState && existingState.status !== "crashed" && checkSessionAlive(requestedHandle) === false && !isAgentRunning(existingState)) {
    if (keepIfLost(existingState) === false) deleteSession(existingState);
  }
}

/** Before the first state file and tmux session, so a refusal leaves nothing behind. */
export function requireProviderExecutable(prov: TuiProvider): void {
  if (which(prov.executable)) return;
  throw new CliError(
    ErrCode.ENV,
    `${prov.executable} not found on $PATH — install the ${prov.label} CLI ` +
      `(\`yaco doctor\` reports which providers are available)`,
  );
}

/** A flag that yaco does not know goes to the provider, so only its last screen explains a typing
 * error. */
export function bootstrapDeathMessage(
  handle: string,
  executable: string,
  report: ExitReport | null,
): string {
  const died = `Session "${handle}" died during bootstrap`;
  if (!report) return died;
  const withCode = `${died} (${executable} exited ${report.exitCode})`;
  return report.output ? `${withCode}:\n${report.output}` : withCode;
}

interface StartRequest {
  prov: TuiProvider;
  args: string[];
  /** `args` with the resume form of the provider. */
  effectiveArgs: string[];
  requestedHandle?: string;
  resumeId?: string;
  cwd: string;
  restored?: LostSession;
}

interface StartedSession {
  state: SessionState;
  postStartInputs: string[];
}

function withStartLock<T>(handle: string, fn: () => T): T {
  validateName(handle);
  return withSendLockSync(handle, "yaco agent start", fn);
}

/** Until the tmux session exists the state looks like one of a dead session, so both come under
 * the send lock of the chosen name. */
function reserveSession(request: StartRequest): StartedSession {
  const { prov, args, requestedHandle } = request;
  if (requestedHandle) withStartLock(requestedHandle, () => reclaimRequestedHandleIfDead(requestedHandle));
  ensureHooks(prov.id);
  while (true) {
    const handle = resolveStartHandle(prov.id, args, listStateHandles(), hasSession);
    const started = withStartLock(handle, () => (readState(handle) ? null : createReserved(handle, request)));
    if (started) return started; // Else another start took the name during the wait.
  }
}

/** The page knows a session by its start time, and an orchestrator starts several in one millisecond:
 * the three digits after it are random. */
function startTime(): string {
  const digits = String(Math.floor(Math.random() * 1000)).padStart(3, "0");
  return new Date().toISOString().replace("Z", `${digits}Z`);
}

const keptOf = ({ spawnedBy, parentSession, parentCreatedAt, parentSessionId, startFlags, permissionMode, restoredAt }: LostSession) =>
  ({ spawnedBy, parentSession, parentCreatedAt, parentSessionId, startFlags, permissionMode, restoredAt });

function createReserved(handle: string, { prov, args, effectiveArgs, resumeId, cwd, restored }: StartRequest): StartedSession {
  if (hasSession(handle)) throw new Error(`tmux session "${handle}" already exists (not managed by multmux)`);

  const createdAt = startTime();
  const inbox = inboxArgs(prov.id, effectiveArgs);
  const state: SessionState = {
    handle,
    provider: prov.id,
    sessionPath: cwd,
    pid: 0,
    sessionId: resumeId ?? "",
    status: "starting",
    createdAt,
    statusEnteredAt: createdAt,
    ...(resumeId ? { resumedFrom: resumeId } : {}),
    ...(inbox && { inbox: true as const }),
    ...(restored ? keptOf(restored)
      : { ...deriveSessionLineage(), startFlags: startFlagsOf(args, prov.command.restorableFlags, prov.command.valueFlags) }),
  };
  withStateLock(handle, () => {
    deletePrompts(handle);
    writeState(state);
  });

  // Claude gets its name at launch, Codex with a `/rename` after the start.
  const startCtx = { handle, args: effectiveArgs, resumeId };
  const commandArgs = prov.command.normalizeStartArgs(startCtx);
  const postStartInputs = [...prov.command.postStartInputs({ ...startCtx, args: commandArgs })];

  try {
    createSession(handle, buildWrappedCommand(handle, createdAt, prov.command.build([...inbox ?? [], ...commandArgs])), cwd);
  } catch (error) {
    deleteSession(state);
    throw error;
  }
  return { state, postStartInputs };
}

export function start(provider: string, args: string[], restored?: LostSession): SessionState {
  const prov = getProvider(provider);
  requireProviderExecutable(prov);
  const cwd = restored?.sessionPath ?? process.cwd();

  // A fork is another conversation, which gets its own id.
  const resumeId = args.includes("--fork-session") ? undefined : extractResume(args, prov.command.valueFlags);

  const effectiveArgs = prov.command.normalizeResumeArgs(args);

  const requestedHandle = extractName(args);
  const { state, postStartInputs } = claimConversation(resumeId, restored, () =>
    reserveSession({ prov, args, effectiveArgs, requestedHandle, resumeId, cwd, restored }));
  const { handle: resolvedName, createdAt } = state;

  if (prov.asksForColors) {
    startOscColorQueryResponder(resolvedName);
  }

  // The wrapper can need some time to start the agent process, so look again for up to 3 s.
  let pid: number | null = null;
  const pidDeadline = Date.now() + 3000;
  while (Date.now() < pidDeadline) {
    const session = followSession(state) ?? state;
    pid = getAgentPid(session.handle, prov.executable);
    if (pid !== null || (checkSessionAlive(session.handle) === false && !afterRename(session))) break;
    sleepSync(200);
  }
  if (pid !== null) {
    syncStateAfterStart(state, pid, false, resumeId ?? "");
  }

  const pane: StartupPane = { handle: resolvedName, prov, sessionPath: cwd, args, createdAt, handled: new Map() };
  const typesOverPrompt = postStartInputs.length > 0 && hasPrompt(stripNameFlag(stripResume(args, prov.command.valueFlags)), prov.command.valueFlags ?? []);
  const ready = waitForReady(pane, typesOverPrompt ? PROMPT_IDLE_MS : STABLE_IDLE_MS) && submitPostStartInputs(pane, postStartInputs);
  // On a busy machine the process came after the time above.
  pid ??= getAgentPid((followSession(state) ?? state).handle, prov.executable);

  let sessionId = resumeId ?? "";
  if (!resumeId) {
    if (prov.sessionId.startResolution === "state-file-only") {
      sessionId = followSession(state)?.sessionId || PENDING_SESSION_ID;
    } else {
      sessionId = waitForSessionId(state, pid ?? 0, prov);
    }
  }

  const synced = syncStateAfterStart(state, pid, ready, sessionId);
  if (synced) recordOriginIfResolved(synced);

  const last = synced ?? state;
  const renamed = checkSessionAlive(last.handle) === false ? afterRename(last) : last;
  if (!renamed) {
    // BEFORE deleteSession, which removes it. The wrapper writes it before its tmux session ends.
    const report = readExitReport(last.handle, createdAt);
    // A kill and an exit with code 0 leave no state.
    if (!report && !followSession(last)) throw new Error(`Session "${last.handle}" ended during its start`);
    deleteSession(last);
    throw new Error(bootstrapDeathMessage(last.handle, prov.executable, report));
  }

  if (!synced && readState(resolvedName)) {
    throw new CliError(ErrCode.CONFLICT, `Session "${resolvedName}" ended, and a new one took its name`);
  }
  if (resumeId) dropIfBack(resumeId);
  return synced ? followSession(synced) ?? synced : { ...state, pid: pid ?? 0, sessionId };
}
