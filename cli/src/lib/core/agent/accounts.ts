/** The identity in the material decides which profile is live, not its name. Token values are
 * never logged or returned. A lock that a killed process left is not taken over: the error names
 * it, and only that error tells the user to remove it. -> See: `doc/main/cli/architecture.md` */

import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as eventLoopTurn, setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { CliError, ErrCode } from "../errors.ts";
import { getYacoHome } from "../paths/yaco-home.ts";
import { isPidAlive } from "../task/lock.ts";
import { userHome } from "./providers/provider-home.ts";

export type Material = Record<string, unknown>;

interface Adapter {
  readLive(home: string): Material | undefined;
  writeLive(home: string, material: Material): void;
  identity(material: Material): string | undefined;
  email(material: Material): string | undefined;
  /** Undefined when the login does not tell it. */
  expiresAt(material: Material): number | undefined;
}

export interface AccountEntry {
  name: string;
  active: boolean;
  expired?: true;
}

export interface ProviderAccounts {
  provider: string;
  live?: { email?: string; profile?: string } | null;
  accounts: AccountEntry[];
  error?: { code: ErrCode; message: string };
}

export interface UseResult {
  provider: string;
  active: string;
  email?: string;
  previous?: string;
  changed: boolean;
  notice?: string;
}

const NAME = /^[a-z0-9][a-z0-9._@+~-]*$/;

/** A younger login file can be half of a sign-in. */
const SETTLE_MS = 30_000;

const LOCK_WAIT_MS = 20_000;
const LOCK_POLL_MS = 50;
const LOCK_HOLD_MAX_MS = 3 * 60_000;

function lockDeadline(): number {
  const override = process.env["YACO_ACCOUNT_LOCK_TIMEOUT_MS"];
  return Date.now() + (override && /^\d+$/.test(override) ? Number(override) : LOCK_WAIT_MS);
}

const NOTICES: Record<string, string> = {
  claude:
    "Running sessions use the new account from their next request. The first request re-fills the prompt cache.",
  codex:
    "Running Codex agents and codex app-server keep the previous account until they restart: restart them now. " +
    "Continue a thread only under the account that created it.",
};

function readJsonFile(path: string): Material | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new CliError(ErrCode.ENV, `cannot read ${path}: ${(thrown as Error).message}`);
  }
  try {
    const parsed = object(JSON.parse(raw));
    if (parsed) return parsed;
  } catch {
    // reported below
  }
  throw new CliError(ErrCode.ENV, `${path} is not a JSON object`);
}

function writePrivate(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    rmSync(temp, { force: true });
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (thrown) {
    rmSync(temp, { force: true });
    throw new CliError(ErrCode.IO, `cannot write ${path}: ${(thrown as Error).message}`);
  }
  try {
    const dir = openSync(join(path, ".."), "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch {
    // best effort
  }
}

function object(value: unknown): Material | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Material) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Claude Code keeps `.claude.json` in CLAUDE_CONFIG_DIR, but in $HOME for the default folder. */
function claudeConfigFile(home: string): string {
  return home === join(userHome(), ".claude") ? join(userHome(), ".claude.json") : join(home, ".claude.json");
}

export function credentialFile(provider: string, home: string): string {
  return join(home, provider === "claude" ? ".credentials.json" : "auth.json");
}

const claude: Adapter = {
  readLive(home) {
    const credentials = readJsonFile(credentialFile("claude", home));
    if (!credentials || !("claudeAiOauth" in credentials)) {
      if (process.platform === "darwin") {
        throw new CliError(ErrCode.ENV, "Claude credentials in the macOS keychain are not supported");
      }
      return undefined;
    }
    return {
      claudeAiOauth: credentials["claudeAiOauth"],
      oauthAccount: readJsonFile(claudeConfigFile(home))?.["oauthAccount"],
    };
  },
  writeLive(home, material) {
    const credentials = credentialFile("claude", home);
    const config = claudeConfigFile(home);
    const before = readJsonFile(credentials);
    writePrivate(credentials, { ...before, claudeAiOauth: material["claudeAiOauth"] });
    try {
      writePrivate(config, { ...readJsonFile(config), oauthAccount: material["oauthAccount"] });
    } catch (thrown) {
      // Never leave one account's tokens beside another account's identity.
      if (before) writePrivate(credentials, before);
      else rmSync(credentials, { force: true });
      throw thrown;
    }
  },
  identity(m) {
    const oauth = object(m["claudeAiOauth"]);
    const complete = text(oauth?.["accessToken"]) && text(oauth?.["refreshToken"]);
    const account = text(object(m["oauthAccount"])?.["accountUuid"]);
    // The tokens and the account are in two files. Newer versions of Claude also mark the tokens
    // with their account: a difference is a mix of two logins.
    const owner = text(oauth?.["accountUuid"]) ?? account;
    return complete && owner === account ? account : undefined;
  },
  email: (m) => text(object(m["oauthAccount"])?.["emailAddress"]),
  expiresAt(m) {
    const oauth = object(m["claudeAiOauth"]);
    const refresh = oauth?.["refreshTokenExpiresAt"];
    if (typeof refresh !== "number") return undefined;
    // The last access token can live longer than the refresh token.
    return Math.max(refresh, Number(oauth?.["expiresAt"]) || 0);
  },
};

const KEYRING_STORE = /^\s*["']?cli_auth_credentials_store["']?\s*=\s*["'](keyring|auto)["']/m;

function topLevel(toml: string): string {
  return toml.split(/^\s*\[/m)[0] ?? "";
}

const codex: Adapter = {
  readLive(home) {
    let config = "";
    try {
      config = readFileSync(join(home, "config.toml"), "utf8");
    } catch (thrown) {
      if ((thrown as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new CliError(ErrCode.ENV, `cannot read ${join(home, "config.toml")}: ${(thrown as Error).message}`);
      }
    }
    if (KEYRING_STORE.test(topLevel(config))) {
      throw new CliError(ErrCode.ENV, "Codex credentials in the OS keyring are not supported");
    }
    return readJsonFile(credentialFile("codex", home));
  },
  writeLive(home, material) {
    writePrivate(credentialFile("codex", home), material);
  },
  identity(m) {
    const tokens = object(m["tokens"]);
    const complete = ["id_token", "access_token", "refresh_token"].every((key) => text(tokens?.[key]));
    return complete ? text(tokens?.["account_id"]) : undefined;
  },
  email(m) {
    const payload = text(object(m["tokens"])?.["id_token"])?.split(".")[1];
    if (!payload) return undefined;
    try {
      return text(object(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")))?.["email"]);
    } catch {
      return undefined;
    }
  },
  expiresAt: () => undefined,
};

const ADAPTERS: Record<string, Adapter> = { claude, codex };

export function accountProviderIds(): string[] {
  return Object.keys(ADAPTERS);
}

function adapter(provider: string): Adapter {
  if (!Object.hasOwn(ADAPTERS, provider)) {
    throw new CliError(
      ErrCode.INVALID,
      `unknown account provider: ${provider}. Available: ${accountProviderIds().join(", ")}`,
    );
  }
  return ADAPTERS[provider]!;
}

export function liveHome(provider: string): string {
  const [variable, fallback] = provider === "claude" ? ["CLAUDE_CONFIG_DIR", ".claude"] : ["CODEX_HOME", ".codex"];
  const override = process.env[variable];
  return override && override !== "" ? override : join(userHome(), fallback);
}

function complete(provider: string, material: Material, where: string): Material {
  if (adapter(provider).identity(material) === undefined) {
    throw new CliError(ErrCode.ENV, `the ${provider} login in ${where} is incomplete (no account id or refresh token, or tokens of another account)`);
  }
  return material;
}

function readLive(provider: string, home: string = liveHome(provider)): Material | undefined {
  const material = adapter(provider).readLive(home);
  return material && complete(provider, material, home);
}

function storeDir(provider: string): string {
  return join(getYacoHome(), "accounts", provider);
}

function ensureStore(provider: string): void {
  for (const dir of [join(getYacoHome(), "accounts"), storeDir(provider)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
}

export function profileFile(provider: string, name: string): string {
  if (!NAME.test(name)) {
    throw new CliError(ErrCode.INVALID, `invalid account name '${name}': use ${NAME.source}`);
  }
  return join(storeDir(provider), `${name}.json`);
}

function profileNames(provider: string): string[] {
  let files: string[];
  try {
    files = readdirSync(storeDir(provider));
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new CliError(ErrCode.IO, `cannot list ${storeDir(provider)}: ${(thrown as Error).message}`);
  }
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .filter((name) => NAME.test(name))
    .sort();
}

function readProfile(provider: string, name: string): Material | undefined {
  const path = profileFile(provider, name);
  const material = readJsonFile(path);
  return material && complete(provider, material, path);
}

function isExpired(provider: string, material: Material): boolean {
  return (adapter(provider).expiresAt(material) ?? Infinity) <= Date.now();
}

function requireUnexpired(provider: string, name: string, material: Material): void {
  if (!isExpired(provider, material)) return;
  throw new CliError(
    ErrCode.ENV,
    `the saved ${provider} login '${name}' expired: sign in to that account again, then run \`yaco agent account save ${provider}\``,
  );
}

function writeProfile(provider: string, name: string, material: Material): void {
  ensureStore(provider);
  writePrivate(profileFile(provider, name), material);
}

function profileOf(provider: string, material: Material): string | undefined {
  const id = adapter(provider).identity(material);
  return profileNames(provider).find((name) => adapter(provider).identity(readProfile(provider, name) ?? {}) === id);
}

function nameFor(provider: string, material: Material): string {
  const a = adapter(provider);
  const saved = profileOf(provider, material);
  if (saved !== undefined) return saved;
  const id = a.identity(material)!;
  const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9._@+-]/g, "_");
  const base = slug(a.email(material) ?? id);
  for (const name of [base, `${base}~${slug(id).slice(0, 8)}`]) {
    if (!readJsonFile(profileFile(provider, name))) return name;
  }
  throw new CliError(ErrCode.CONFLICT, `no free profile name for the ${provider} login ${base}`);
}

function resolveName(provider: string, query: string): string {
  profileFile(provider, query);
  const names = profileNames(provider);
  if (names.includes(query)) return query;
  const matches = names.filter((name) => name.startsWith(query));
  if (matches.length === 1) return matches[0]!;
  throw new CliError(
    matches.length === 0 ? ErrCode.NOT_FOUND : ErrCode.INVALID,
    `${matches.length === 0 ? "no" : "more than one"} ${provider} profile matches '${query}'. ` +
      `Profiles: ${names.join(", ") || "none"}`,
  );
}

let held = 0;
let deferredExit: number | undefined;
const SIGNALS = { SIGTERM: () => (deferredExit = 143), SIGINT: () => (deferredExit = 130), SIGHUP: () => (deferredExit = 129) } as const;

export function stopRequested(): boolean {
  return deferredExit !== undefined;
}

/** A signal in the middle of a write-back would lose the login, so it waits for the end of the
 * operation. */
function holdSignals(): () => void {
  if (held++ === 0) for (const [signal, handler] of Object.entries(SIGNALS)) process.on(signal, handler);
  return () => {
    if (--held > 0) return;
    for (const [signal, handler] of Object.entries(SIGNALS)) process.off(signal, handler);
    if (deferredExit !== undefined) process.exit(deferredExit);
  };
}

function lockOwner(path: string): number | undefined | null {
  try {
    const pid = Number.parseInt(readFileSync(path, "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch (thrown) {
    return (thrown as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

function startedAfter(pid: number, ms: number): boolean {
  const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return Date.parse(ps.stdout ?? "") > ms + 60_000; // The margin is for a corrected clock.
}

/** The link of a complete file: a lock is never seen without its owner. */
function tryAcquire(lock: string): boolean {
  const temp = `${lock}.${process.pid}.tmp`;
  writeFileSync(temp, String(process.pid), { mode: 0o600 });
  try {
    linkSync(temp, lock);
    return true;
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code !== "EEXIST") throw thrown;
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

class BusyError extends CliError {}

function lockError(lock: string, owner: number | undefined, alive: boolean): CliError {
  const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
  const old = Date.now() - since >= LOCK_HOLD_MAX_MS;
  if (!alive || (old && startedAfter(owner!, since))) {
    return new CliError(
      ErrCode.LOCK,
      `account profile is locked by process ${owner ?? "?"}, which does not run: remove the lock file ${lock}`,
    );
  }
  const message = `account profile is in use by process ${owner} since ${new Date(since).toISOString()}: ${lock} — retry later`;
  return old ? new CliError(ErrCode.LOCK, message) : new BusyError(ErrCode.LOCK, message);
}

async function acquire(lock: string, deadline: number): Promise<void> {
  while (!tryAcquire(lock)) {
    const owner = lockOwner(lock);
    if (owner === null) continue; // Released between the two calls.
    const alive = owner !== undefined && isPidAlive(owner) === true;
    // The owner can release the lock and end between the two calls.
    if (!alive && lockOwner(lock) !== owner) continue;
    if (!alive || deferredExit !== undefined || Date.now() >= deadline) {
      throw lockError(lock, owner, alive);
    }
    await sleep(LOCK_POLL_MS);
  }
}

function release(lock: string): void {
  if (lockOwner(lock) === process.pid) rmSync(lock, { force: true });
}

/** The live lock is for a read of the live login that a write follows. The profile lock lets only one
 * process refresh: two refreshes of one refresh token can make it invalid. Always in this order, so
 * that two operations cannot wait for each other. */
async function lock(provider: string, names: Array<string | undefined>, deadline: number): Promise<() => void> {
  ensureStore(provider);
  const paths = [...new Set(names)]
    .map((name) => (name === undefined ? join(storeDir(provider), ".live.lock") : `${profileFile(provider, name)}.lock`))
    .sort();
  const owned: string[] = [];
  const done = holdSignals();
  const releaseAll = () => {
    let failure: unknown;
    for (const path of owned) {
      try {
        release(path);
      } catch (thrown) {
        failure ??= thrown;
      }
    }
    done();
    if (failure) throw failure;
  };
  try {
    for (const path of paths) {
      await acquire(path, deadline);
      owned.push(path);
    }
    // A signal handler runs only in a turn of the event loop.
    await eventLoopTurn();
    if (deferredExit !== undefined) throw new CliError(ErrCode.LOCK, "stopped by a signal");
  } catch (thrown) {
    releaseAll();
    throw thrown;
  }
  return releaseAll;
}

/** `before` was read before the wait for the lock. A different login can also be half of a
 * sign-in, with the tokens of one account and the identity of another. */
function requireSameLive(provider: string, before: Material | undefined): void {
  if (!isDeepStrictEqual(readLive(provider), before)) {
    throw new CliError(ErrCode.CONFLICT, `the ${provider} login changed during the operation — retry`);
  }
}

export function listAccounts(provider: string): ProviderAccounts {
  const a = adapter(provider);
  try {
    const live = readLive(provider);
    const liveId = live ? a.identity(live) : undefined;
    const accounts = profileNames(provider).map(
      (name): AccountEntry => {
        const material = readProfile(provider, name) ?? {};
        const active = liveId !== undefined && a.identity(material) === liveId;
        return { name, active, ...(!active && isExpired(provider, material) ? { expired: true } : {}) };
      },
    );
    const profile = accounts.find((entry) => entry.active)?.name;
    const email = live ? a.email(live) : undefined;
    return {
      provider,
      live: live ? { ...(email ? { email } : {}), ...(profile ? { profile } : {}) } : null,
      accounts,
    };
  } catch (thrown) {
    if (!(thrown instanceof CliError)) throw thrown;
    return { provider, accounts: [], error: { code: thrown.code, message: thrown.message } };
  }
}

export async function saveAccount(
  provider: string,
  deadline: number = lockDeadline(),
): Promise<{ provider: string; name: string; email?: string }> {
  const unlockLive = await lock(provider, [undefined], deadline);
  try {
    const live = readLive(provider);
    if (!live) throw new CliError(ErrCode.NOT_FOUND, `no ${provider} login to save — sign in first`);
    const name = nameFor(provider, live);
    const unlockProfile = await lock(provider, [name], deadline);
    try {
      requireSameLive(provider, live);
      writeProfile(provider, name, live);
    } finally {
      unlockProfile();
    }
    const email = adapter(provider).email(live);
    return { provider, name, ...(email ? { email } : {}) };
  } finally {
    unlockLive();
  }
}

export async function autosaveAccount(provider: string): Promise<void> {
  const file = statSync(credentialFile(provider, liveHome(provider)), { throwIfNoEntry: false });
  if (file && Date.now() - file.mtimeMs < SETTLE_MS) return;
  const live = readLive(provider);
  if (!live) return;
  const name = profileOf(provider, live);
  if (name !== undefined && isDeepStrictEqual(readProfile(provider, name), live)) return;
  try {
    await saveAccount(provider, 0);
  } catch (thrown) {
    if (!(thrown instanceof BusyError)) throw thrown;
  }
}

export async function useAccount(provider: string, query: string): Promise<UseResult> {
  const a = adapter(provider);
  const deadline = lockDeadline();
  const unlockLive = await lock(provider, [undefined], deadline);
  try {
    const name = resolveName(provider, query);
    const target = readProfile(provider, name);
    if (!target) throw new CliError(ErrCode.NOT_FOUND, `no ${provider} profile '${name}'`);
    const live = readLive(provider);
    const previous = live ? nameFor(provider, live) : undefined;
    const email = a.email(target);
    const result = { provider, active: name, ...(email ? { email } : {}) };
    if (previous === name) return { ...result, changed: false };

    const unlockProfiles = await lock(provider, previous ? [previous, name] : [name], deadline);
    try {
      requireSameLive(provider, live);
      const incoming = readProfile(provider, name);
      if (!incoming) throw new CliError(ErrCode.NOT_FOUND, `${provider} profile '${name}' was removed`);
      requireUnexpired(provider, name, incoming);
      if (live && previous) writeProfile(provider, previous, live);
      a.writeLive(liveHome(provider), incoming);
      return { ...result, ...(previous ? { previous } : {}), changed: true, notice: NOTICES[provider]! };
    } finally {
      unlockProfiles();
    }
  } finally {
    unlockLive();
  }
}

/** The profile lock of the live login, for a read in which the provider can refresh it: a switch
 * waits for that lock before it saves the login. Without a lock when it cannot be had, because the
 * numbers must still come. Only the profile lock, or this and a switch could wait for each other. */
export async function withLiveProfile<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  const nameOfLive = (): string | undefined => {
    try {
      const live = readLive(provider);
      return live && nameFor(provider, live);
    } catch {
      return undefined;
    }
  };
  const deadline = lockDeadline();
  for (let name = nameOfLive(); name !== undefined;) {
    let unlock: () => void;
    try {
      unlock = await lock(provider, [name], deadline);
    } catch {
      if (stopRequested()) throw new CliError(ErrCode.LOCK, "stopped by a signal");
      break;
    }
    try {
      const now = nameOfLive(); // A switch can end during the wait.
      if (now === name) return await fn();
      name = now;
    } finally {
      unlock();
    }
  }
  return fn();
}

/** Never copies the live login: a refresh of the copy takes the token away from the sessions that run.
 * When a new token cannot be written back, the temporary home is its only copy and stays. The profile
 * lock is held to the end, so that no switch comes between, and a second reader finds what `store` kept. */
export async function withProfile<T>(
  provider: string,
  name: string,
  fn: (home: string, live: boolean) => Promise<T>,
  store: (value: T, generation: number) => void,
): Promise<T> {
  const a = adapter(provider);
  const path = profileFile(provider, name);
  const unlock = await lock(provider, [name], lockDeadline());
  try {
    const profile = readProfile(provider, name);
    if (!profile) throw new CliError(ErrCode.NOT_FOUND, `no ${provider} profile '${name}'`);
    const live = readLive(provider);
    if (live && a.identity(live) === a.identity(profile)) {
      const value = await fn(liveHome(provider), true);
      // A sign-in of the provider does not take our lock: the numbers must still be of this
      // account.
      const after = readLive(provider);
      if (!after || a.identity(after) !== a.identity(profile)) {
        throw new CliError(ErrCode.CONFLICT, `the ${provider} login changed while '${name}' was being probed — retry`);
      }
      store(value, statSync(path).mtimeMs);
      return value;
    }
    requireUnexpired(provider, name, profile);
    const home = mkdtempSync(join(tmpdir(), `yaco-account-${provider}-`));
    let value: T;
    try {
      a.writeLive(home, profile);
      value = await fn(home, false);
    } finally {
      const after = a.readLive(home);
      if (after && a.identity(after) === a.identity(profile) && JSON.stringify(after) !== JSON.stringify(profile)) {
        try {
          writeProfile(provider, name, after);
        } catch (thrown) {
          throw new CliError(
            ErrCode.IO,
            `could not save the refreshed ${provider} login back to '${name}'; it is kept in ${home}: ${(thrown as Error).message}`,
          );
        }
      }
      rmSync(home, { recursive: true, force: true });
    }
    store(value, statSync(path).mtimeMs);
    return value;
  } finally {
    unlock();
  }
}
