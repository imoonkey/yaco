import { sendKeysWhenInputEmpty, withSendLockSync } from "../../lib/core/agent/guarded-input.ts";
import {
  capturePane,
  captureScreen,
  createSession,
  getAgentPid,
  hasSession,
  checkSessionAlive,
  sendRawKeys,
  startOscColorQueryResponder,
} from "../../lib/core/agent/tmux.ts";
import { getProvider } from "../../lib/core/agent/providers/index.ts";
import { stripNameFlag } from "../../lib/core/agent/providers/args.ts";
import { isIdle } from "../../lib/core/agent/providers/idle.ts";
import { isInputEmpty } from "../../lib/core/agent/providers/input-box.ts";
import type { StartupInterstitial, TuiProvider } from "../../lib/core/agent/providers/types.ts";
import {
  buildDefaultSessionName,
  extractName,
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
import { recordOriginIfResolved } from "../../lib/core/agent/origin.ts";
import {
  deleteSession,
  readExitReport,
  readState,
  updateState,
  withStateLock,
  writeState,
  listStateHandles,
  resolveRenamedHandle,
  type ExitReport,
} from "../../lib/core/agent/session-state.ts";
import { callingAgent } from "../../lib/core/agent/whoami.ts";
import { sleepSync } from "../../lib/core/sleep.ts";

const READY_TIMEOUT_MS = 30000;
const POLL_MS = 500;
const STABLE_IDLE_MS = 1000;
/** The same for a start with a prompt. Codex shows an empty composer before it runs that,
 *  and holds what is typed there until the turn is over. The hook of the turn comes long
 *  before this. */
const PROMPT_IDLE_MS = 10_000;
const SID_POLL_TIMEOUT_MS = 3000;
const SID_POLL_MS = 200;

function findPatternMatch(pattern: RegExp, output: string): RegExpExecArray | null {
  pattern.lastIndex = 0;
  const match = pattern.exec(output);
  pattern.lastIndex = 0;
  return match;
}

function interstitialKey(interstitial: StartupInterstitial, index: number): string {
  return `${index}:${interstitial.pattern.source}:${interstitial.pattern.flags}`;
}

function sessionIdPriority(sessionId: string): number {
  if (!sessionId) return 0;
  if (sessionId === PENDING_SESSION_ID) return 1;
  return 2;
}

function syncStateAfterStart(
  target: Pick<SessionState, "handle" | "createdAt">,
  pid: number | null,
  ready: boolean,
  sessionId: string,
): SessionState | null {
  const written = updateState(target, (state) => {
    const current = { ...state };
    if (pid !== null && pid > 0) current.pid = pid;
    // Status progression: starting→idle only. The hook is the authority for the rest.
    if (current.status === "starting" && ready) setStatus(current, "idle");
    if (sessionIdPriority(sessionId) > sessionIdPriority(current.sessionId)) current.sessionId = sessionId;
    return JSON.stringify(current) === JSON.stringify(state) ? null : current;
  });
  if (written) return written;
  const current = readState(target.handle);
  return current?.createdAt === target.createdAt ? current : null;
}

/** Outcome of one interstitial-handling poll:
 *   - "none":    nothing matched/handled; caller continues idle detection.
 *   - "handled": keys were sent; caller resets idle tracking and keeps polling.
 *   - "blocked": a guarded dialog failed its trust gate; the session was written
 *                blocked(trust) with NO keys sent, and waitForReady must bail. */
type InterstitialOutcome = "none" | "handled" | "blocked";

/** Auto-answer a startup TUI dialog (trust folder, hook review, ...) declared by
 *  the provider adapter. Sends the first matching interstitial's keys in order,
 *  pausing `settleMs` between them. A matched, current dialog whose `guard`
 *  returns false is NOT auto-answered: the session is blocked with the
 *  interstitial's `blockReason` (fail-closed startup trust gate) and "blocked"
 *  is returned so the caller stops waiting. */
export function handleStartupInterstitial(
  handle: string,
  output: string,
  interstitials: readonly StartupInterstitial[],
  handled: Map<string, number>,
  sessionPath: string,
): InterstitialOutcome {
  for (let i = 0; i < interstitials.length; i++) {
    const interstitial = interstitials[i]!;
    const key = interstitialKey(interstitial, i);
    const answeredAt = handled.get(key);
    if (answeredAt !== undefined && Date.now() - answeredAt < (interstitial.retryMs ?? Infinity)) continue;
    const match = findPatternMatch(interstitial.pattern, output);
    if (!match) continue;
    const afterMatch = output.slice(match.index + match[0].length);
    if (interstitial.skipWhenPattern && findPatternMatch(interstitial.skipWhenPattern, afterMatch)) continue;

    // Fail-closed trust gate: a genuinely-current guarded dialog YACO cannot
    // vouch for must not be auto-dismissed. Mark handled (don't re-write every
    // poll), block the session, send no keys.
    if (interstitial.guard && !interstitial.guard(sessionPath)) {
      handled.set(key, Date.now());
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

    handled.set(key, Date.now());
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
  createdAt: string;
  /** When each interstitial was last answered. */
  handled: Map<string, number>;
}

/** Poll until the status settles, or the screen stays settled for
 *  `stableMs`, answering startup dialogs on the way. False when the session is gone, a dialog blocks it, or time runs out. */
function pollStartup(
  { handle, prov, sessionPath, createdAt, handled }: StartupPane,
  statusSettled: (status: SessionState["status"]) => boolean,
  screenSettled: (output: string) => boolean,
  stableMs = STABLE_IDLE_MS,
): boolean {
  const start = Date.now();
  let settledSince: number | null = null;
  while (Date.now() - start < READY_TIMEOUT_MS) {
    if (!hasSession(handle)) return false;
    const state = readState(handle);
    if (state && statusSettled(state.status)) return state.createdAt === createdAt;

    try {
      // Under the lock no other session can take the name between the look and a key.
      const { output, outcome } = withSendLockSync(handle, "yaco agent start", () => {
        if (readState(handle)?.createdAt !== createdAt) return { output: "", outcome: "replaced" as const };
        const output = stripAnsi(capturePane(handle, 80, true));
        return { output, outcome: handleStartupInterstitial(handle, output, prov.command.startupInterstitials ?? [], handled, sessionPath) };
      });
      if (outcome === "replaced") return false;
      // A failed trust gate already wrote blocked(trust); bail so the session
      // stays paused on the dialog instead of spinning to the ready timeout.
      if (outcome === "blocked") return false;
      if (outcome === "none" && screenSettled(output)) {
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

/** Hook-first ready detection. Hook is the source of truth for status; screen is fallback
 *  for adapter-declared startup interstitials and for hook-less / hook-broken scenarios. */
function waitForReady(pane: StartupPane, stableMs: number): boolean {
  return pollStartup(
    pane,
    (status) => status !== "starting",
    (output) => isIdle(output),
    stableMs,
  );
}

/** Wait until the provider has taken a submitted input out of its composer. A
 *  first empty screen can still be the one from before the paste.
 *  Codex draws its composer before it can run anything: it holds an Enter
 *  ("Waiting for startup"), and text sent meanwhile joins the held input. It
 *  can also open a hooks-review dialog only then. */
function waitForInputTaken(pane: StartupPane): boolean {
  return pollStartup(
    pane,
    (status) => status === "blocked",
    () => isInputEmpty(captureScreen(pane.handle), pane.prov.id),
  );
}

/** Poll for sessionId from state file (hook) and provider storage correlation. */
function waitForSessionId(
  handle: string,
  pid: number,
  prov: TuiProvider,
  sessionCreatedMs?: number,
  sessionPath?: string,
  timeoutMs: number = SID_POLL_TIMEOUT_MS,
): string {
  const start = Date.now();
  const pending = prov.sessionId.pendingValue;
  while (Date.now() - start < timeoutMs) {
    // Check state file (hook may have written sessionId)
    const state = readState(handle);
    if (state?.sessionId && state.sessionId !== pending) return state.sessionId;
    // Try provider storage correlation (adapter-owned scan/DB lookup)
    const resolved = prov.sessionId.resolve({ pid, sessionCreatedMs, sessionPath });
    if (resolved) return resolved.sessionId;
    if (checkSessionAlive(handle) === false) break;
    sleepSync(SID_POLL_MS);
  }
  return pending;
}

/** Derive session lineage from the environment at start, before writing state.
 *
 *  Precedence (per design):
 *    YACO_AGENT_HANDLE present  -> spawnedBy=agent, parentSession=<the calling session,
 *                                  else the resolved handle>
 *    YACO_AGENT_SPAWNED_BY=user:web -> spawnedBy=user:web
 *    otherwise                  -> spawnedBy=user:terminal
 *
 *  The wrapper exports YACO_AGENT_HANDLE for every provider process, so a child
 *  `yaco agent start` from inside an agent inherits its parent's handle. That
 *  handle may be stale if the parent was renamed after launch (env can't be
 *  mutated in place), so we normalize it through the `.renamed-*` breadcrumb
 *  chain. A malformed inherited handle is ignored (falls through to web/terminal)
 *  rather than aborting the start. */
export function deriveSessionLineage(
  env: NodeJS.ProcessEnv = process.env,
): { spawnedBy: SpawnedBy; parentSession?: string; parentCreatedAt?: string } {
  const parent = env["YACO_AGENT_HANDLE"]?.trim();
  if (parent && isValidSessionHandle(parent)) {
    // The inherited handle can be that of another session now, so it proves no parent.
    const caller = callingAgent({ env });
    return caller && caller !== "unknown"
      ? { spawnedBy: "agent", parentSession: caller.handle, parentCreatedAt: caller.createdAt }
      : { spawnedBy: "agent", parentSession: resolveRenamedHandle(parent) };
  }
  if (env["YACO_AGENT_SPAWNED_BY"] === "user:web") {
    return { spawnedBy: "user:web" };
  }
  return { spawnedBy: "user:terminal" };
}

export function resolveStartHandle(
  provider: string,
  args: string[],
  name: string | undefined,
  existingHandles: readonly string[],
  hasLiveSession: (handle: string) => boolean,
): string {
  const requestedName = name ?? extractName(args);
  if (!requestedName) {
    return buildDefaultSessionName(provider);
  }

  validateName(requestedName);
  return resolveName(
    requestedName,
    (handle) => hasLiveSession(handle) || existingHandles.includes(handle),
  );
}

/** Extract resume ID from passthrough args — supports both flag and positional forms:
 *  --resume <id>, --resume=<id>, or `resume <id>` as leading positional subcommand. */
export function extractResume(args: string[]): string | undefined {
  // Flag form: --resume <id> or --resume=<id>
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--resume" && i + 1 < args.length) return args[i + 1];
    if (arg.startsWith("--resume=")) return arg.slice("--resume=".length);
  }
  // Positional form: args[0] === "resume" and args[1] is the id
  if (args.length >= 2 && args[0] === "resume" && !args[1]!.startsWith("-")) {
    return args[1];
  }
  return undefined;
}

/** Remove resume flag+value or positional `resume <id>` from args */
export function stripResume(args: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    // Flag form
    if (arg === "--resume") { i++; continue; }
    if (arg.startsWith("--resume=")) continue;
    result.push(arg);
  }
  // Positional form: if result starts with "resume <id>", strip them
  if (result.length >= 2 && result[0] === "resume" && !result[1]!.startsWith("-")) {
    return result.slice(2);
  }
  return result;
}


/** An argument that is neither a flag nor the value of one. */
export function hasPrompt(args: readonly string[], valueFlags: readonly string[]): boolean {
  return args.some((arg, i) => !arg.startsWith("-") && !valueFlags.includes(args[i - 1] ?? ""));
}

/** Submit the adapter's post-start inputs. False when the provider did not take
 *  one, so the session is not ready for a message. */
function submitPostStartInputs(pane: StartupPane, inputs: readonly string[]): boolean {
  for (const input of inputs) {
    sendKeysWhenInputEmpty({ handle: pane.handle, provider: pane.prov.id, createdAt: pane.createdAt }, input);
    if (!waitForInputTaken(pane)) return false;
  }
  return true;
}

/** Targeted dead-handle reclaim: free a requested handle whose tmux session is
 *  gone so name resolution can reuse it. Validates first (shell-injection guard
 *  on a raw handle). A `crashed` tombstone is dead-but-retained and is NOT
 *  reclaimed — the crash must be observed first; a same-handle start gets a
 *  collision-suffixed handle instead (clear it with `yaco agent kill` to reuse). */
export function reclaimRequestedHandleIfDead(requestedHandle: string): void {
  validateName(requestedHandle);
  const existingState = readState(requestedHandle);
  if (existingState && existingState.status !== "crashed" && checkSessionAlive(requestedHandle) === false) {
    deleteSession(existingState);
  }
}

/** Refuse to start a provider whose executable is not installed.
 *
 *  The same `which` `doctor` and `agent status` report from, so a machine where
 *  they say `claude: not found` is exactly the machine that refuses here. It
 *  runs before the handle is resolved and before any state file or tmux session
 *  exists, so a refusal leaves nothing behind to clean up — and it is the only
 *  bootstrap failure yaco can name in advance. Everything else the provider
 *  rejects (a mistyped yaco flag, forwarded verbatim by design) can only be
 *  reported after the fact, from what the pane held when it died. */
export function requireProviderExecutable(prov: TuiProvider): void {
  if (which(prov.executable)) return;
  throw new CliError(
    ErrCode.ENV,
    `${prov.executable} not found on $PATH — install the ${prov.label} CLI ` +
      `(\`yaco doctor\` reports which providers are available)`,
  );
}

/** What a session that died during bootstrap is allowed to say.
 *
 *  `start` binds four yaco flags and forwards every other token to the provider
 *  CLI verbatim — deliberately, because that is what lets a caller pass
 *  arbitrary provider arguments through. The consequence is that a mistyped
 *  yaco flag is a PROVIDER error, and the provider is the only one who can
 *  describe it. yaco cannot validate it away without taking passthrough with
 *  it, so the fix is not validation but carriage: the wrapper salvages the
 *  pane, and this turns it into the message.
 *
 *  With no report — a wrapper that could not capture, a tmux that was already
 *  gone — the sentence is byte-identical to the one this always produced. */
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
  name?: string;
  requestedHandle?: string;
  resumeId?: string;
  cwd: string;
}

interface StartedSession {
  state: SessionState;
  postStartInputs: string[];
}

function withStartLock<T>(handle: string, fn: () => T): T {
  validateName(handle);
  return withSendLockSync(handle, "yaco agent start", fn);
}

/** Choose a name, write the first state, and create the tmux session. Until that session
 *  exists the state looks like one of a dead session, so both come under the send lock of
 *  the chosen name. */
function reserveSession(request: StartRequest): StartedSession {
  const { prov, args, name, requestedHandle } = request;
  // G11: Targeted dead-handle reclaim — if the requested handle has a stale state
  // file for a dead session, free it so name resolution doesn't think it's taken.
  // A `crashed` tombstone is preserved (see reclaimRequestedHandleIfDead).
  if (requestedHandle) withStartLock(requestedHandle, () => reclaimRequestedHandleIfDead(requestedHandle));
  ensureHooks(prov.id);
  while (true) {
    const handle = resolveStartHandle(prov.id, args, name, listStateHandles(), hasSession);
    const started = withStartLock(handle, () => (readState(handle) ? null : createReserved(handle, request)));
    if (started) return started; // Else another start took the name during the wait.
  }
}

function createReserved(handle: string, { prov, effectiveArgs, resumeId, cwd }: StartRequest): StartedSession {
  if (hasSession(handle)) throw new Error(`tmux session "${handle}" already exists (not managed by multmux)`);

  const createdAt = new Date().toISOString();
  const state: SessionState = {
    handle,
    provider: prov.id,
    sessionPath: cwd,
    pid: 0,
    sessionId: resumeId ?? "",
    status: "starting",
    createdAt,
    statusEnteredAt: createdAt, // entered "starting" now; advances on each transition
    ...(resumeId ? { resumedFrom: resumeId } : {}),
    ...deriveSessionLineage(),
  };
  withStateLock(handle, () => {
    deletePrompts(handle);
    writeState(state);
  });

  // Adapters own all name-flag behavior: Claude injects --name at launch, Codex
  // strips --name and learns its handle via post-start inputs (/rename).
  const startCtx = { handle, args: effectiveArgs, resumeId };
  const commandArgs = prov.command.normalizeStartArgs(startCtx);
  const postStartInputs = [...prov.command.postStartInputs({ ...startCtx, args: commandArgs })];

  try {
    createSession(handle, buildWrappedCommand(handle, createdAt, prov.command.build(commandArgs)), cwd);
  } catch (error) {
    deleteSession(state);
    throw error;
  }
  return { state, postStartInputs };
}

export function start(provider: string, passthroughArgs: string[] | string, name?: string): SessionState {
  // Support legacy string prompt for backward compat
  const args: string[] = typeof passthroughArgs === "string"
    ? (passthroughArgs ? [passthroughArgs] : [])
    : passthroughArgs;

  const prov = getProvider(provider);
  requireProviderExecutable(prov);
  const cwd = process.cwd();

  // Extract --resume <id> from passthrough args (flag or positional form)
  const resumeId = extractResume(args);

  // Canonicalize resume args into the provider's native form (Claude: --resume
  // flag; Codex: resume subcommand). Adapters own the rewrite.
  const effectiveArgs = prov.command.normalizeResumeArgs(args);

  const requestedHandle = name ?? extractName(args);
  const { state, postStartInputs } = reserveSession({ prov, args, effectiveArgs, name, requestedHandle, resumeId, cwd });
  const { handle: resolvedName, createdAt } = state;

  // Provider-runtime terminal compatibility: detached-tmux OSC 10/11 color-query
  // responder, started only when the adapter declares it (headless PTY behavior).
  if (prov.terminal?.respondToColorQuery) {
    startOscColorQueryResponder(resolvedName);
  }

  // Capture PID — poll briefly since the agent process may not have spawned yet
  // inside the wrapper. Read-modify-write to avoid overwriting hook changes.
  let pid: number | null = null;
  const pidDeadline = Date.now() + 3000;
  while (Date.now() < pidDeadline) {
    pid = getAgentPid(resolvedName, prov.executable);
    if (pid !== null || checkSessionAlive(resolvedName) === false) break;
    sleepSync(200);
  }
  if (pid !== null) {
    syncStateAfterStart(state, pid, false, resumeId ?? "");
  }

  const pane: StartupPane = { handle: resolvedName, prov, sessionPath: cwd, createdAt, handled: new Map() };
  const typesOverPrompt = postStartInputs.length > 0 && hasPrompt(stripNameFlag(stripResume(args)), prov.command.valueFlags ?? []);
  const ready = waitForReady(pane, typesOverPrompt ? PROMPT_IDLE_MS : STABLE_IDLE_MS) && submitPostStartInputs(pane, postStartInputs);

  // Resolve sessionId — skip polling if already known from --resume
  let sessionId = resumeId ?? "";
  if (!resumeId) {
    if (prov.sessionId.startResolution === "state-file-only") {
      // Trust hook-written state; provider storage is not scanned at start.
      sessionId = readState(resolvedName)?.sessionId || prov.sessionId.pendingValue;
    } else {
      const resolvedPid = pid ?? 0;
      const sessionCreatedMs = new Date(state.createdAt).getTime();
      sessionId = waitForSessionId(
        resolvedName,
        resolvedPid,
        prov,
        sessionCreatedMs,
        cwd,
        SID_POLL_TIMEOUT_MS,
      );
    }
  }

  const synced = syncStateAfterStart(state, pid, ready, sessionId);
  if (synced) recordOriginIfResolved(synced);

  // G9: If session died during bootstrap, throw instead of returning phantom state
  if (checkSessionAlive(resolvedName) === false) {
    // Read the report BEFORE deleteSession, which removes it with the rest of the
    // handle's breadcrumbs. Race-free: the wrapper writes it from inside its
    // EXIT trap, and the tmux session outlives the wrapper — so a session tmux
    // confirms is gone is one whose report is already on disk.
    const report = readExitReport(resolvedName, state.createdAt);
    deleteSession(state);
    throw new Error(bootstrapDeathMessage(resolvedName, prov.executable, report));
  }

  if (!synced && readState(resolvedName)) {
    throw new CliError(ErrCode.CONFLICT, `Session "${resolvedName}" ended, and a new one took its name`);
  }
  return synced ?? { ...state, pid: pid ?? 0, sessionId };
}
