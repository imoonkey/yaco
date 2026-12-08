/** Saved provider logins ("accounts") and the machine-wide switch between them.
 *
 *  A profile is the provider's own credential material, copied verbatim into
 *  `<yacoHome>/accounts/<provider>/<name>.json`. The identity inside the
 *  material, not the profile name, decides which profile is live.
 *
 *  Every read-modify-write of a profile holds `<profile>.lock`, because two
 *  concurrent token refreshes of one refresh token can invalidate it.
 *
 *  Token values are never logged or returned.
 */

import { mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError, ErrCode } from "../errors.ts";
import { getYacoHome } from "../paths/yaco-home.ts";
import { userHome } from "./providers/provider-home.ts";

export type Material = Record<string, unknown>;

interface Adapter {
  /** The live login in `home`, or undefined when logged out. */
  readLive(home: string): Material | undefined;
  writeLive(home: string, material: Material): void;
  identity(material: Material): string | undefined;
  email(material: Material): string | undefined;
}

export interface AccountEntry {
  name: string;
  email?: string;
  active: boolean;
}

export interface ProviderAccounts {
  provider: string;
  /** null when logged out; `profile` is absent when the live login has no profile. */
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

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

const NOTICES: Record<string, string> = {
  claude:
    "Running sessions use the new account from their next request. The first request re-fills the prompt cache.",
  codex: "Restart running Codex agents to use the new account.",
};

// -- File helpers --

function readJsonFile(path: string): Material | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new CliError(ErrCode.ENV, `cannot read ${path}: ${(thrown as Error).message}`);
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Material;
  } catch {
    // reported below
  }
  throw new CliError(ErrCode.ENV, `${path} is not a JSON object`);
}

/** Temp file + rename, mode 600; the parent is created 700 when missing. */
function writePrivate(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    const fd = openSync(temp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(value, null, 2) + "\n");
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (thrown) {
    rmSync(temp, { force: true });
    throw new CliError(ErrCode.IO, `cannot write ${path}: ${(thrown as Error).message}`);
  }
}

function object(value: unknown): Material | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Material) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// -- Adapters --

/** Claude Code keeps `.claude.json` inside CLAUDE_CONFIG_DIR, or in $HOME for the default dir. */
function claudeConfigFile(home: string): string {
  return home === join(userHome(), ".claude") ? join(userHome(), ".claude.json") : join(home, ".claude.json");
}

const claude: Adapter = {
  readLive(home) {
    const oauth = object(readJsonFile(join(home, ".credentials.json"))?.["claudeAiOauth"]);
    if (!oauth) {
      if (process.platform === "darwin") {
        throw new CliError(ErrCode.ENV, "Claude credentials in the macOS keychain are not supported");
      }
      return undefined;
    }
    return { claudeAiOauth: oauth, oauthAccount: readJsonFile(claudeConfigFile(home))?.["oauthAccount"] };
  },
  writeLive(home, material) {
    const credentials = join(home, ".credentials.json");
    writePrivate(credentials, { ...readJsonFile(credentials), claudeAiOauth: material["claudeAiOauth"] });
    const config = claudeConfigFile(home);
    writePrivate(config, { ...readJsonFile(config), oauthAccount: material["oauthAccount"] });
  },
  identity: (m) => text(object(m["oauthAccount"])?.["accountUuid"]),
  email: (m) => text(object(m["oauthAccount"])?.["emailAddress"]),
};

const KEYRING_STORE = /^\s*cli_auth_credentials_store\s*=\s*"(keyring|auto)"/m;

const codex: Adapter = {
  readLive(home) {
    const auth = readJsonFile(join(home, "auth.json"));
    if (!auth) {
      let config = "";
      try {
        config = readFileSync(join(home, "config.toml"), "utf8");
      } catch {
        // no config: file store
      }
      if (KEYRING_STORE.test(config)) {
        throw new CliError(ErrCode.ENV, "Codex credentials in the OS keyring are not supported");
      }
    }
    return auth;
  },
  writeLive(home, material) {
    writePrivate(join(home, "auth.json"), material);
  },
  identity: (m) => text(object(m["tokens"])?.["account_id"]),
  email(m) {
    const payload = text(object(m["tokens"])?.["id_token"])?.split(".")[1];
    if (!payload) return undefined;
    try {
      return text(object(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")))?.["email"]);
    } catch {
      return undefined;
    }
  },
};

const ADAPTERS: Record<string, Adapter> = { claude, codex };

export function accountProviderIds(): string[] {
  return Object.keys(ADAPTERS);
}

function adapter(provider: string): Adapter {
  const found = ADAPTERS[provider];
  if (!found) {
    throw new CliError(
      ErrCode.INVALID,
      `unknown account provider: ${provider}. Available: ${accountProviderIds().join(", ")}`,
    );
  }
  return found;
}

/** The provider home the provider CLI itself uses, from the environment. */
export function liveHome(provider: string): string {
  const [variable, fallback] = provider === "claude" ? ["CLAUDE_CONFIG_DIR", ".claude"] : ["CODEX_HOME", ".codex"];
  const override = process.env[variable];
  return override && override !== "" ? override : join(userHome(), fallback);
}

/** The live login, or undefined when logged out. A login without an identity is ENV. */
function readLive(provider: string, home: string = liveHome(provider)): Material | undefined {
  const a = adapter(provider);
  const material = a.readLive(home);
  if (material && a.identity(material) === undefined) {
    throw new CliError(ErrCode.ENV, `the ${provider} login in ${home} has no account identity`);
  }
  return material;
}

// -- Profile store --

function storeDir(provider: string): string {
  return join(getYacoHome(), "accounts", provider);
}

export function profileFile(provider: string, name: string): string {
  if (!NAME.test(name)) {
    throw new CliError(ErrCode.INVALID, `invalid account name '${name}': use ${NAME.source}`);
  }
  return join(storeDir(provider), `${name}.json`);
}

function profileNames(provider: string): string[] {
  try {
    return readdirSync(storeDir(provider))
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -".json".length))
      .filter((name) => NAME.test(name))
      .sort();
  } catch {
    return [];
  }
}

function readProfile(provider: string, name: string): Material | undefined {
  return readJsonFile(profileFile(provider, name));
}

/** The profile name whose identity matches `material`. */
function profileOf(provider: string, material: Material): string | undefined {
  const id = adapter(provider).identity(material);
  return profileNames(provider).find((name) => {
    const profile = readProfile(provider, name);
    return profile !== undefined && adapter(provider).identity(profile) === id;
  });
}

/** The profile that holds the live login, if any. */
export function activeProfile(provider: string): string | undefined {
  const live = readLive(provider);
  return live ? profileOf(provider, live) : undefined;
}

function ownerAlive(lock: string): boolean {
  const pid = Number.parseInt(readFileSync(lock, "utf8"), 10);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (thrown) {
    return (thrown as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function acquire(lock: string): void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch (thrown) {
      if ((thrown as NodeJS.ErrnoException).code !== "EEXIST") throw thrown;
      let alive = true;
      try {
        alive = ownerAlive(lock);
      } catch {
        // the owner released it between open and read: retry
        alive = false;
      }
      if (alive) break;
      rmSync(lock, { force: true });
    }
  }
  throw new CliError(ErrCode.LOCK, `account profile is in use by another yaco process: ${lock}`);
}

/** Lock every named profile (O_EXCL, no waiting); returns the release. */
function lockProfiles(provider: string, names: string[]): () => void {
  mkdirSync(storeDir(provider), { recursive: true, mode: 0o700 });
  const held: string[] = [];
  const release = () => held.forEach((lock) => rmSync(lock, { force: true }));
  try {
    for (const name of [...new Set(names)].sort()) {
      const lock = `${profileFile(provider, name)}.lock`;
      acquire(lock);
      held.push(lock);
    }
  } catch (thrown) {
    release();
    throw thrown;
  }
  return release;
}

function writeProfile(provider: string, name: string, material: Material): void {
  mkdirSync(join(getYacoHome(), "accounts"), { recursive: true, mode: 0o700 });
  writePrivate(profileFile(provider, name), material);
}

// -- Operations --

export function listAccounts(provider: string): ProviderAccounts {
  try {
    const a = adapter(provider);
    const live = readLive(provider);
    const liveId = live ? a.identity(live) : undefined;
    const accounts = profileNames(provider).map((name): AccountEntry => {
      const profile = readProfile(provider, name) ?? {};
      const email = a.email(profile);
      return { name, ...(email ? { email } : {}), active: liveId !== undefined && a.identity(profile) === liveId };
    });
    const profile = accounts.find((entry) => entry.active)?.name;
    const email = live ? a.email(live) : undefined;
    return {
      provider,
      live: live ? { ...(email ? { email } : {}), ...(profile ? { profile } : {}) } : null,
      accounts,
    };
  } catch (thrown) {
    if (!(thrown instanceof CliError) || thrown.code === ErrCode.INVALID) throw thrown;
    return { provider, accounts: [], error: { code: thrown.code, message: thrown.message } };
  }
}

export function saveAccount(provider: string, name: string): { provider: string; name: string; email?: string } {
  const a = adapter(provider);
  profileFile(provider, name);
  const live = readLive(provider);
  if (!live) throw new CliError(ErrCode.NOT_FOUND, `no ${provider} login to save — sign in first`);
  const id = a.identity(live);
  const holder = profileOf(provider, live);
  if (holder !== undefined && holder !== name) {
    throw new CliError(ErrCode.CONFLICT, `this ${provider} login is already saved as '${holder}'`);
  }
  const release = lockProfiles(provider, [name]);
  try {
    const existing = readProfile(provider, name);
    if (existing && a.identity(existing) !== id) {
      throw new CliError(
        ErrCode.CONFLICT,
        `profile '${name}' holds a different ${provider} account (${a.email(existing) ?? "unknown"})`,
      );
    }
    writeProfile(provider, name, live);
    const email = a.email(live);
    return { provider, name, ...(email ? { email } : {}) };
  } finally {
    release();
  }
}

export function useAccount(provider: string, name: string): UseResult {
  const a = adapter(provider);
  const target = readProfile(provider, name);
  if (!target) {
    const names = profileNames(provider);
    throw new CliError(
      ErrCode.NOT_FOUND,
      `no ${provider} profile '${name}'. Profiles: ${names.join(", ") || "none"}`,
    );
  }
  const live = readLive(provider);
  const previous = live ? profileOf(provider, live) : undefined;
  if (live && previous === undefined) {
    throw new CliError(
      ErrCode.CONFLICT,
      `the current ${provider} login (${a.email(live) ?? "unknown"}) has no profile — save the current login first: yaco agent account save ${provider} <name>`,
    );
  }
  const email = a.email(target);
  const result = { provider, active: name, ...(email ? { email } : {}) };
  if (previous === name) return { ...result, changed: false };

  const release = lockProfiles(provider, previous ? [previous, name] : [name]);
  try {
    // Re-read under the locks: the provider may have rotated tokens meanwhile.
    const outgoing = readLive(provider);
    if (outgoing && previous) writeProfile(provider, previous, outgoing);
    a.writeLive(liveHome(provider), readProfile(provider, name) ?? target);
    return { ...result, ...(previous ? { previous } : {}), changed: true, notice: NOTICES[provider]! };
  } finally {
    release();
  }
}

/** Run `fn` against a throwaway provider home that holds a copy of profile
 *  `name`, then write the (possibly rotated) login back into the profile.
 *  The profile lock is held throughout; the temp home is always removed. */
export async function withProfileHome<T>(
  provider: string,
  name: string,
  fn: (home: string) => Promise<T>,
): Promise<T> {
  const a = adapter(provider);
  const release = lockProfiles(provider, [name]);
  try {
    const profile = readProfile(provider, name);
    if (!profile) throw new CliError(ErrCode.NOT_FOUND, `no ${provider} profile '${name}'`);
    const home = mkdtempSync(join(tmpdir(), `yaco-account-${provider}-`));
    try {
      a.writeLive(home, profile);
      try {
        return await fn(home);
      } finally {
        const after = readLive(provider, home);
        if (after && a.identity(after) === a.identity(profile) && JSON.stringify(after) !== JSON.stringify(profile)) {
          writeProfile(provider, name, after);
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}
