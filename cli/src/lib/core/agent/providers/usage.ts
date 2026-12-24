/** Access tokens are read at each probe, and are never logged, cached or returned. */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { rmSync, statSync, readFileSync } from "node:fs";
import type { Readable } from "node:stream";
import { CliError, ErrCode } from "../../errors.ts";
import { usageCacheFile } from "../../paths/yaco-home.ts";
import { writePrivateJson } from "../../replace-file.ts";
import { autosaveAccount, credentialFile, liveHome, profileFile, stopRequested, withProfile } from "../accounts.ts";
import { refreshCommand } from "./refresh-command.ts";

export interface UsageWindow {
  /** As the provider says it: Codex gives a duration ("7d"), Claude a name ("weekly"). Neither
   * follows from the other, so a map of both to one list would be a guess. */
  window: string;
  /** A model or the name of a limit. Absent for the whole account. */
  scope?: string;
  percent: number;
  /** ISO 8601. Absent when the provider does not say it. */
  resetsAt?: string;
}

export interface ProviderUsage {
  provider: string;
  /** The saved account that was asked for. */
  account?: string;
  plan?: string;
  /** Empty when the account has no limits, or when the probe failed. After a rate limit, a
   * network error or a timeout they are the last numbers, if there are any from the last day. */
  windows: UsageWindow[];
  /** When the numbers were fetched: older than now from the cache. */
  checkedAt: string;
  error?: { code: ErrCode; message: string };
  /** Why the live login could not be saved to its account profile. */
  saveError?: { code: ErrCode; message: string };
}

type Quota = Pick<ProviderUsage, "plan" | "windows">;

function failure(thrown: unknown): { code: ErrCode; message: string } {
  return thrown instanceof CliError
    ? { code: thrown.code, message: thrown.message }
    : { code: ErrCode.INTERNAL, message: thrown instanceof Error ? thrown.message : String(thrown) };
}

/** For a limit without a duration, which the schema of Codex allows. */
const UNSPECIFIED_WINDOW = "quota";

/** The Claude endpoint soon limits the rate of repeated polls. */
const CACHE_TTL_MS = 120_000;

/** When the provider does not say how long. */
const RATE_LIMIT_HOLD_MS = 5 * 60_000;
/** The longest wait that a provider can ask for. */
const RATE_LIMIT_HOLD_MAX_MS = 60 * 60_000;

/** This says nothing about the login, so the last numbers stay useful. */
class NoAnswerError extends CliError {}

const LAST_NUMBERS_MAX_AGE_MS = 24 * 60 * 60_000;

const CODEX_PROBE_TIMEOUT_MS = 20_000;
/** Longer than the refresh timeout of the provider (Codex: 45 s). A kill after it used the old
 * refresh token, but before it wrote the new one, loses the login. */
const REFRESH_TIMEOUT_MS = 90_000;
/** After a signal: more than the refresh timeout of Codex, less than the 90 s after which
 *  systemd kills a service that does not stop. */
const CODEX_STOP_TIMEOUT_MS = 50_000;
/** How long the login file must be unchanged to be completely written. */
const CODEX_WRITE_MS = 1_000;
const CLAUDE_PROBE_TIMEOUT_MS = 15_000;
const TERMINATE_GRACE_MS = 2_000;
const STDERR_TAIL_BYTES = 4_096;
const STDERR_DRAIN_GRACE_MS = 500;

/** `Number.isFinite` is not enough: `new Date(1e20)` is an invalid date, and `toISOString()`
 * throws on it. */
function toIsoOrUndefined(ms: number): string | undefined {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Above 100 is true too (overage): the meter clamps it. */
function isUsablePercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** An empty name would show as a blank row. */
function isUsableName(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function formatWindowDuration(mins: number): string {
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

/** Undefined without a usable percentage. A reset time that is missing or invalid is only left
 * out. */
function toWindow(
  window: string,
  scope: string | undefined,
  percent: unknown,
  resetsAtMs: number,
): UsageWindow | undefined {
  if (!isUsablePercent(percent) || !isUsableName(window)) return undefined;
  const resetsAt = toIsoOrUndefined(resetsAtMs);
  return {
    window,
    ...(isUsableName(scope) ? { scope } : {}),
    percent,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

/** In the schema of Codex each field can be null. */
interface CodexWindow {
  usedPercent?: number | null;
  windowDurationMins?: number | null;
  /** Epoch seconds. */
  resetsAt?: number | null;
}

interface CodexLimit {
  limitId?: string | null;
  limitName?: string | null;
  primary?: CodexWindow | null;
  secondary?: CodexWindow | null;
  planType?: string | null;
}

interface CodexRateLimits {
  rateLimits?: CodexLimit | null;
  rateLimitsByLimitId?: Record<string, CodexLimit> | null;
}

/** `rateLimitsByLimitId` also has the limits of single models, which often end first. */
export function normalizeCodexQuota(result: CodexRateLimits): Quota {
  const accountWide = result.rateLimits ?? undefined;
  const byId = result.rateLimitsByLimitId ?? undefined;
  const limits = byId && Object.keys(byId).length > 0 ? Object.values(byId) : accountWide ? [accountWide] : [];

  const windows: UsageWindow[] = [];
  for (const limit of limits) {
    // The entry with the top-level limitId is that of the whole account.
    const scope =
      limit.limitId && limit.limitId === accountWide?.limitId
        ? undefined
        : (limit.limitName ?? limit.limitId ?? undefined);
    for (const window of [limit.primary, limit.secondary]) {
      if (!window) continue;
      const mins = window.windowDurationMins;
      const resetsAt = window.resetsAt;
      // 0 or less would show an impossible window, such as "0d".
      const named = typeof mins === "number" && Number.isFinite(mins) && mins > 0;
      const normalized = toWindow(
        named ? formatWindowDuration(mins) : UNSPECIFIED_WINDOW,
        scope,
        window.usedPercent,
        typeof resetsAt === "number" ? resetsAt * 1000 : Number.NaN,
      );
      if (normalized) windows.push(normalized);
    }
  }

  const plan = accountWide?.planType ?? limits[0]?.planType ?? undefined;
  return { ...(plan ? { plan } : {}), windows };
}

/** Without a listener, two late errors stop yaco: `error` after a failed start, and `EPIPE` on
 * stdin when the child is gone. Only the first one is reported, because the read already tells
 * the other. */
interface CodexProc {
  child: ChildProcessWithoutNullStreams;
  /** Not `close`: an orphaned grandchild keeps the pipes open, and the command would hang. */
  exited: Promise<void>;
  /** Resolves also when the write failed: the read decides. Never ends the stream, because the
   * app-server exits at the end of its input, before it answers. */
  send(message: Record<string, unknown>): Promise<void>;
  spawnError(): NodeJS.ErrnoException | undefined;
}

function spawnCodexAppServer(home: string = liveHome("codex"), live = true): CodexProc {
  // Its own process group: Ctrl-C must not stop it between the rotation of a token and its write.
  const appServer = ["app-server", "--listen", "stdio://"];
  const [command, args] = live ? ["codex", appServer] : refreshCommand("codex", appServer);
  const child = spawn(command, args, {
    env: { ...process.env, CODEX_HOME: home },
    detached: true,
  });
  let spawnFailure: NodeJS.ErrnoException | undefined;
  child.on("error", (error: NodeJS.ErrnoException) => { spawnFailure ??= error; });
  child.stdin.on("error", () => { /* observed so EPIPE cannot crash the command */ });

  return {
    child,
    exited: new Promise<void>((resolve) => {
      // Only `error` comes when it never started: `terminate` must not wait for a process that does
      // not exist.
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    }),
    send: (message) =>
      new Promise<void>((resolve) => {
        child.stdin.write(JSON.stringify(message) + "\n", () => resolve());
      }),
    spawnError: () => spawnFailure,
  };
}

/** The command needs a real `codex` to reach it. */
export const _spawnCodexAppServerForTests = spawnCodexAppServer;

/** Waits for the end of the child, so that none outlives the command. Safe to call twice. */
async function terminate(proc: CodexProc): Promise<void> {
  proc.child.kill();
  const escalate = setTimeout(() => proc.child.kill("SIGKILL"), TERMINATE_GRACE_MS);
  try {
    await proc.exited;
  } finally {
    clearTimeout(escalate);
  }
}

/** Drains from the start and keeps only the tail: a flood must not fill the memory, and a full
 * pipe must not block the child. */
function drainStderr(stream: Readable): {
  settle(): Promise<void>;
  cancel(): void;
  text(): string;
} {
  let buffered = "";
  const decoder = new TextDecoder();
  stream.on("data", (chunk: Buffer) => {
    buffered = (buffered + decoder.decode(chunk, { stream: true })).slice(-STDERR_TAIL_BYTES);
  });
  // The exit of the child tells what it did, not its pipe.
  stream.on("error", () => {});
  const drained = new Promise<void>((resolve) => stream.once("close", resolve));
  return {
    // An orphaned grandchild can keep the pipe open, so the wait has a limit. The timer starts only
    // here, because each good probe would wait for it too.
    settle: async (): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STDERR_DRAIN_GRACE_MS);
      });
      try {
        await Promise.race([drained, grace]);
      } finally {
        clearTimeout(timer);
      }
    },
    // A pending read would keep the event loop alive.
    cancel: () => stream.destroy(),
    text: () => {
      const tail = buffered.trim().split("\n").slice(-3).join("; ").trim();
      return tail ? `: ${tail}` : "";
    },
  };
}

type RpcOutcome =
  | { ok: true; message: Record<string, unknown> }
  | { ok: false; reason: "timeout" | "exited" };

/** The stream ended; `RpcOutcome` says why. */
const STREAM_TEARDOWN_CODES: ReadonlySet<string> = new Set([
  "ERR_STREAM_PREMATURE_CLOSE",
  "ERR_STREAM_DESTROYED",
  "EPIPE",
  "ECONNRESET",
]);

function isStreamTeardown(thrown: unknown): boolean {
  const code = (thrown as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && STREAM_TEARDOWN_CODES.has(code);
}

async function readRpcResponse(
  stream: Readable,
  id: number,
  timeoutMs: number,
): Promise<RpcOutcome> {
  const decoder = new TextDecoder();
  // Tells a timeout from a child that closed its stdout.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stream.destroy();
  }, timeoutMs);
  let buffered = "";
  try {
    for await (const chunk of stream) {
      buffered += decoder.decode(chunk as Buffer, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim() === "") continue;
        // The app-server writes only JSON lines: the catch of the probe reports a malformed one.
        const message = JSON.parse(line) as Record<string, unknown>;
        if (message["id"] === id) return { ok: true, message };
      }
    }
  } catch (thrown) {
    if (!isStreamTeardown(thrown)) throw thrown;
  } finally {
    clearTimeout(timer);
    // A pending read would keep the event loop alive.
    stream.destroy();
  }
  return { ok: false, reason: timedOut ? "timeout" : "exited" };
}

/** Codex refreshes the token and reads the quota in one process. After a signal, end it when it
 * has written the new login, or at the time limit. */
function endCodexAfterSignal(proc: CodexProc, home: string): () => void {
  const written = () => credentialGeneration(credentialFile("codex", home));
  const before = written();
  let stoppedAt: number | undefined;
  const timer = setInterval(() => {
    if (!stopRequested()) return;
    stoppedAt ??= Date.now();
    const now = written();
    const stored = now !== undefined && now !== before && Date.now() - now >= CODEX_WRITE_MS;
    if (!stored && Date.now() - stoppedAt < CODEX_STOP_TIMEOUT_MS) return;
    clearInterval(timer);
    void terminate(proc);
  }, 200);
  return () => clearInterval(timer);
}

async function probeCodex(home: string, live: boolean): Promise<Quota> {
  const timeoutMs = live ? CODEX_PROBE_TIMEOUT_MS : REFRESH_TIMEOUT_MS;
  const proc = spawnCodexAppServer(home, live);
  const stderr = drainStderr(proc.child.stderr);
  const watchDone = live ? undefined : endCodexAfterSignal(proc, home);
  const diagnosis = async (): Promise<string> => {
    await terminate(proc);
    await stderr.settle();
    return stderr.text();
  };
  try {
    // The app-server rejects every other request until the initialize response
    // is followed by the `initialized` notification.
    for (const message of [
      { method: "initialize", id: 1, params: { clientInfo: { name: "yaco", title: "YACO", version: "0.1.0" } } },
      { method: "initialized", params: {} },
      { method: "account/rateLimits/read", id: 2 },
    ]) {
      await proc.send(message);
    }

    const outcome = await readRpcResponse(proc.child.stdout, 2, timeoutMs);
    if (!outcome.ok) {
      if (outcome.reason === "timeout") {
        throw new NoAnswerError(
          ErrCode.TIMEOUT,
          `codex app-server did not report quota within ${timeoutMs}ms`,
        );
      }
      // First, because it waits for the child: a failure to start is then known.
      const detail = await diagnosis();
      const failedToStart = proc.spawnError();
      if (failedToStart) {
        throw new CliError(
          ErrCode.ENV,
          failedToStart.code === "ENOENT"
            ? "codex CLI not found on PATH"
            : `could not start the codex CLI: ${failedToStart.message}`,
        );
      }
      throw new CliError(
        ErrCode.ENV,
        `codex app-server exited before reporting quota${detail}`,
      );
    }

    const failure = outcome.message["error"] as { message?: string } | undefined;
    if (failure) {
      throw new CliError(
        ErrCode.ENV,
        `codex rejected the quota request: ${failure.message ?? "unknown error"} ` +
          "(run `codex` and sign in with ChatGPT)",
      );
    }
    return normalizeCodexQuota((outcome.message["result"] ?? {}) as CodexRateLimits);
  } finally {
    watchDone?.();
    await terminate(proc);
    stderr.cancel();
  }
}

const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_OAUTH_BETA = "oauth-2025-04-20";

interface ClaudeLimit {
  group?: string;
  kind?: string;
  percent?: number;
  resets_at?: string;
  scope?: { model?: { display_name?: string | null } | null; surface?: string | null } | null;
}

interface ClaudeUsage {
  limits?: ClaudeLimit[];
}

/** Not the fields `five_hour` and `seven_day`: only `limits[]` has the windows of single models,
 * which often end first. */
export function normalizeClaudeQuota(usage: ClaudeUsage, plan?: string): Quota {
  const windows: UsageWindow[] = [];
  for (const limit of usage.limits ?? []) {
    const normalized = toWindow(
      limit.group ?? limit.kind ?? UNSPECIFIED_WINDOW,
      limit.scope?.model?.display_name ?? limit.scope?.surface ?? undefined,
      limit.percent,
      Date.parse(limit.resets_at ?? ""),
    );
    if (normalized) windows.push(normalized);
  }
  return { ...(plan ? { plan } : {}), windows };
}

interface ClaudeCredentials {
  claudeAiOauth?: {
    accessToken?: string;
    expiresAt?: number;
    subscriptionType?: string;
  };
}

function readMacosKeychainCredentials(): string | undefined {
  if (process.platform !== "darwin") return undefined;
  const found = spawnSync(
    "security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    { encoding: "utf-8" },
  );
  // Null when there is no `security`.
  if (found.status !== 0) return undefined;
  const blob = (found.stdout ?? "").trim();
  return blob === "" ? undefined : blob;
}

function readClaudeCredentials(home: string, live: boolean): { token: string; plan?: string } {
  const path = credentialFile("claude", home);
  let raw: string | undefined;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // macOS has the login in the keychain and not in a file, and only the live one.
    raw = live ? readMacosKeychainCredentials() : undefined;
  }
  if (raw === undefined) {
    throw new CliError(
      ErrCode.ENV,
      `Claude credentials not found at ${path} — run \`claude\` and sign in`,
    );
  }
  // Checked, not cast: a token that is not a string must never be sent.
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError(ErrCode.ENV, `Claude credentials at ${path} are not valid JSON — run \`claude\` to sign in again`);
  }
  const oauth = (parsed as ClaudeCredentials | null)?.claudeAiOauth;
  if (!oauth || typeof oauth !== "object" || !isUsableName(oauth.accessToken)) {
    throw new CliError(
      ErrCode.ENV,
      `no Claude OAuth token in ${path} — subscription quota needs a signed-in session, not an API key`,
    );
  }
  if (typeof oauth.expiresAt === "number" && oauth.expiresAt <= Date.now()) {
    throw new CliError(ErrCode.ENV, "Claude OAuth token expired — run `claude` to refresh it");
  }
  return {
    token: oauth.accessToken,
    ...(isUsableName(oauth.subscriptionType) ? { plan: oauth.subscriptionType } : {}),
  };
}

class RateLimitError extends NoAnswerError {
  readonly until: number;

  constructor(until: number) {
    super(ErrCode.RATE_LIMIT, "the Claude usage endpoint is rate-limiting this client — retry in a few minutes");
    this.until = until;
  }
}

/** It has a number of seconds or a date. */
function retryAt(header: string | null): number {
  const now = Date.now();
  const at = header === null ? NaN : /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isNaN(at) ? now + RATE_LIMIT_HOLD_MS : Math.min(at, now + RATE_LIMIT_HOLD_MAX_MS);
}

async function probeClaude(home: string, live: boolean): Promise<Quota> {
  const { token, plan } = readClaudeCredentials(home, live);
  let response: Response;
  try {
    response = await fetch(CLAUDE_USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, "anthropic-beta": CLAUDE_OAUTH_BETA },
      signal: AbortSignal.timeout(CLAUDE_PROBE_TIMEOUT_MS),
    });
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    throw new NoAnswerError(ErrCode.IO, `could not reach the Claude usage endpoint: ${detail}`);
  }

  if (response.status === 429) {
    throw new RateLimitError(retryAt(response.headers.get("retry-after")));
  }
  if (response.status === 401 || response.status === 403) {
    throw new CliError(
      ErrCode.ENV,
      `Claude rejected the OAuth token (HTTP ${response.status}) — run \`claude\` to re-authenticate`,
    );
  }
  if (!response.ok) {
    throw new NoAnswerError(ErrCode.IO, `Claude usage endpoint returned HTTP ${response.status}`);
  }
  return normalizeClaudeQuota((await response.json()) as ClaudeUsage, plan);
}

/** The identity of a cache entry: a new login or token rewrites the file. Undefined without a
 * file (a keyring, the macOS keychain): the cache must then not be used, or one account gets the
 * numbers of another. */
function credentialGeneration(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

interface CacheEntry {
  credentialGeneration: number;
  checkedAt: string;
  plan?: string;
  windows: UsageWindow[];
}

/** The cache is not trusted: only known fields with a checked value reach the output. */
function parseCachedWindow(raw: unknown): UsageWindow | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const { window, scope, percent, resetsAt } = value;
  if (!isUsableName(window) || !isUsablePercent(percent)) return undefined;
  if (scope !== undefined && !isUsableName(scope)) return undefined;
  if (resetsAt !== undefined && (typeof resetsAt !== "string" || toIsoOrUndefined(Date.parse(resetsAt)) === undefined)) {
    return undefined;
  }
  return {
    window,
    ...(scope !== undefined ? { scope } : {}),
    percent,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

function parseCacheEntry(raw: unknown): CacheEntry | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const { credentialGeneration: generation, checkedAt, plan, windows } = value;
  if (typeof generation !== "number" || typeof checkedAt !== "string") return undefined;
  if (plan !== undefined && typeof plan !== "string") return undefined;
  if (!Array.isArray(windows)) return undefined;
  const parsed: UsageWindow[] = [];
  for (const window of windows) {
    const entry = parseCachedWindow(window);
    if (!entry) return undefined;
    parsed.push(entry);
  }
  return {
    credentialGeneration: generation,
    checkedAt,
    ...(plan !== undefined ? { plan } : {}),
    windows: parsed,
  };
}

/** Absent, torn or from the future (a clock change) is a miss, never a failure. */
function readCache(provider: string, account: string | undefined): { entry: CacheEntry; age: number } | undefined {
  try {
    const entry = parseCacheEntry(JSON.parse(readFileSync(usageCacheFile(provider, account), "utf8")));
    const age = entry ? Date.now() - Date.parse(entry.checkedAt) : -1;
    return entry && age >= 0 ? { entry, age } : undefined;
  } catch {
    return undefined;
  }
}

function cachedUsage(provider: string, account: string | undefined, generation: number): ProviderUsage | undefined {
  const cached = readCache(provider, account);
  if (!cached || cached.entry.credentialGeneration !== generation || cached.age >= CACHE_TTL_MS) return undefined;
  const { credentialGeneration: _generation, ...usage } = cached.entry;
  return { provider, ...usage };
}

/** Without a window that has reset since then: its percentage is not true any more. */
function lastNumbers(provider: string, account: string | undefined): Omit<ProviderUsage, "provider"> | undefined {
  const cached = readCache(provider, account);
  if (!cached || cached.age >= LAST_NUMBERS_MAX_AGE_MS) return undefined;
  const { credentialGeneration: generation, ...usage } = cached.entry;
  // A profile has one identity for its life, and a refresh of its token rewrites the file.
  if (account === undefined && generation !== credentialGeneration(credentialFile(provider, liveHome(provider)))) return undefined;
  const windows = usage.windows.filter(({ resetsAt }) => resetsAt === undefined || Date.parse(resetsAt) > Date.now());
  return windows.length > 0 ? { ...usage, windows } : undefined;
}

function writeCache(usage: ProviderUsage, account: string | undefined, generation: number): void {
  // An empty answer can be temporary, so it is not kept for the whole TTL.
  if (usage.windows.length === 0) return;
  const entry: CacheEntry = {
    credentialGeneration: generation,
    checkedAt: usage.checkedAt,
    ...(usage.plan ? { plan: usage.plan } : {}),
    windows: usage.windows,
  };
  writeCacheFile(usageCacheFile(usage.provider, account), entry);
}

function writeCacheFile(path: string, entry: CacheEntry | Hold): void {
  try {
    writePrivateJson(path, entry);
  } catch {
    // A cache that cannot be written only costs a re-probe next time.
  }
}

/** A probe before its end gets the same answer, and can make the limit longer. */
interface Hold {
  credentialGeneration: number;
  until: number;
}

function holdFile(provider: string, account: string | undefined): string {
  return `${usageCacheFile(provider, account)}.hold`;
}

function throwIfHeld(provider: string, account: string | undefined, generation: number): void {
  let hold: Partial<Hold> | null;
  try {
    hold = JSON.parse(readFileSync(holdFile(provider, account), "utf8"));
  } catch {
    return;
  }
  // A profile has one identity for its life, and a refresh of its token rewrites the file.
  const sameLogin = account !== undefined || hold?.credentialGeneration === generation;
  const left = sameLogin && typeof hold?.until === "number" ? hold.until - Date.now() : 0;
  // A longer time than a hold can have is from another clock.
  if (left > 0 && left <= RATE_LIMIT_HOLD_MAX_MS) throw new RateLimitError(hold!.until!);
}

const PROBES: Record<string, (home: string, live: boolean) => Promise<Quota>> = {
  claude: probeClaude,
  codex: probeCodex,
};

/** Claude Code refreshes the login itself: yaco never speaks the token-refresh protocol. Codex
 * needs no step, because its app-server refreshes before it answers. */
function refreshClaude(home: string): Promise<void> {
  const [command, args] = refreshCommand("claude", ["auth", "status"]);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, CLAUDE_CONFIG_DIR: home },
      stdio: "ignore",
      detached: true, // As the Codex app-server above.
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new NoAnswerError(ErrCode.TIMEOUT, `claude auth status did not finish within ${REFRESH_TIMEOUT_MS}ms`));
    }, REFRESH_TIMEOUT_MS);
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new CliError(
          ErrCode.ENV,
          error.code === "ENOENT" ? "claude CLI not found on PATH" : `could not start the claude CLI: ${error.message}`,
        ),
      );
    });
    // Its exit status does not matter: the probe judges the token it left behind.
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const REFRESH: Record<string, (home: string) => Promise<void>> = { claude: refreshClaude };

export function usageProviderIds(): string[] {
  return Object.keys(PROBES);
}

/** The window that stops the work first is at the top. */
function byWindowOrder(a: UsageWindow, b: UsageWindow): number {
  if (a.percent !== b.percent) return b.percent - a.percent;
  if (a.window !== b.window) return a.window.localeCompare(b.window);
  return (a.scope ?? "").localeCompare(b.scope ?? "");
}

/** A saved account is read under its profile lock: as the live login when it is that one, else in
 * a temporary home with a copy of its profile, refreshed first. A profile has one identity, so
 * its cache goes by the mtime of its file. */
async function quotaOf(
  provider: string,
  probeHome: (home: string, live: boolean) => Promise<Quota>,
  opts: { fresh: boolean; account?: string },
): Promise<ProviderUsage> {
  const { account } = opts;
  // Before the probe: after a new login during it, the numbers of the old account would get the
  // identity of the new one.
  const generation = credentialGeneration(
    account === undefined ? credentialFile(provider, liveHome(provider)) : profileFile(provider, account),
  );
  if (!opts.fresh && generation !== undefined) {
    const hit = cachedUsage(provider, account, generation);
    if (hit) return { ...hit, ...(account !== undefined ? { account } : {}) };
    // A saved account can be the live login, which has its own limit: that is known under the lock.
    if (account === undefined) throwIfHeld(provider, undefined, generation);
  }
  const probe: typeof probeHome = async (home, live) => {
    try {
      const quota = await probeHome(home, live);
      rmSync(holdFile(provider, account), { force: true });
      return quota;
    } catch (thrown) {
      if (thrown instanceof RateLimitError && generation !== undefined) {
        writeCacheFile(holdFile(provider, account), { credentialGeneration: generation, until: thrown.until });
      }
      throw thrown;
    }
  };
  if (account === undefined) {
    const usage: ProviderUsage = { provider, ...(await probe(liveHome(provider), true)), checkedAt: new Date().toISOString() };
    if (generation !== undefined) writeCache(usage, undefined, generation);
    return usage;
  }
  const { value, generation: written } = await withProfile(provider, account, async (home, live) => {
    if (live) return readOne(provider, { fresh: opts.fresh });
    // The last owner of the lock can have an answer already.
    const current = opts.fresh ? undefined : credentialGeneration(profileFile(provider, account));
    if (current !== undefined) {
      const hit = cachedUsage(provider, account, current);
      if (hit) return hit;
      throwIfHeld(provider, account, current);
    }
    await REFRESH[provider]?.(home);
    // The store of the new token must not wait for the quota: a service manager kills a slow stop.
    if (stopRequested()) throw new CliError(ErrCode.LOCK, "stopped by a signal");
    return { ...(await probe(home, live)), checkedAt: new Date().toISOString() };
  });
  const usage: ProviderUsage = { provider, account, ...value };
  if (!usage.error) writeCache(usage, account, written);
  return usage;
}

async function readOne(provider: string, opts: { fresh: boolean; account?: string }): Promise<ProviderUsage> {
  const probe = PROBES[provider];
  if (!probe) {
    throw new CliError(ErrCode.INVALID, `provider does not report usage: ${provider}`);
  }
  try {
    return await quotaOf(provider, probe, opts);
  } catch (thrown) {
    const account = opts.account !== undefined ? { account: opts.account } : {};
    const last = thrown instanceof NoAnswerError ? lastNumbers(provider, opts.account) : undefined;
    return { provider, ...account, ...(last ?? { windows: [], checkedAt: new Date().toISOString() }), error: failure(thrown) };
  }
}

/** The autosave comes after the probe, because the probe can refresh the tokens. It also follows
 * a failed one. */
async function readLiveUsage(provider: string, fresh: boolean): Promise<ProviderUsage> {
  const usage = await readOne(provider, { fresh });
  try {
    await autosaveAccount(provider);
    return usage;
  } catch (thrown) {
    return { ...usage, saveError: failure(thrown) };
  }
}

/** A provider that fails gives an entry with `error`, so that the others stay visible. A read of
 * the live logins also saves them to their profiles. */
export async function readUsage(
  providerIds: string[],
  opts: { fresh: boolean; account?: string },
): Promise<ProviderUsage[]> {
  const entries = await Promise.all(
    providerIds.map((provider) => (opts.account === undefined ? readLiveUsage(provider, opts.fresh) : readOne(provider, opts))),
  );
  return entries.map((entry) => ({ ...entry, windows: [...entry.windows].sort(byWindowOrder) }));
}
