/** `yaco agent account list|save|use` — the credential-profile store.
 *
 *  Hermetic: every case runs in its own temp root that holds HOME, YACO_HOME,
 *  CLAUDE_CONFIG_DIR and CODEX_HOME. Tokens are fixed fake strings, and every
 *  case asserts that none of them reaches stdout or stderr.
 */
import { describe, it, expect, afterAll } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spawn } from "node:child_process";
import { CLI_ENTRY, runCli } from "../../../helpers/cli-process.ts";

const TMP: string[] = [];
afterAll(() => {
  for (const dir of TMP) rmSync(dir, { recursive: true, force: true });
});

interface World {
  root: string;
  env: Record<string, string>;
  claudeDir: string;
  claudeConfig: string;
  codexDir: string;
  store: string;
}

function makeWorld(opts: { defaultClaudeDir?: boolean } = {}): World {
  const root = mkdtempSync(join(tmpdir(), "yaco-account-"));
  TMP.push(root);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    NO_COLOR: "1",
    YACO_ACCOUNT_LOCK_TIMEOUT_MS: "100",
    HOME: root,
    YACO_HOME: join(root, ".yaco"),
    CODEX_HOME: join(root, "codex"),
    CLAUDE_CONFIG_DIR: join(root, "claude"),
  };
  if (opts.defaultClaudeDir) delete env["CLAUDE_CONFIG_DIR"];
  const claudeDir = opts.defaultClaudeDir ? join(root, ".claude") : join(root, "claude");
  return {
    root,
    env,
    claudeDir,
    claudeConfig: opts.defaultClaudeDir ? join(root, ".claude.json") : join(claudeDir, ".claude.json"),
    codexDir: join(root, "codex"),
    store: join(root, ".yaco", "accounts"),
  };
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, "utf8"));
}

const claudeOauth = (who: string, rev = 1) => ({
  accessToken: `sk-access-${who}-${rev}`,
  refreshToken: `sk-refresh-${who}-${rev}`,
  expiresAt: 4_102_444_800_000,
  subscriptionType: "max",
});
const claudeAccount = (who: string) => ({ accountUuid: `uuid-${who}`, emailAddress: `${who}@example.com` });
const claudeProfile = (who: string, rev = 1) => ({ claudeAiOauth: claudeOauth(who, rev), oauthAccount: claudeAccount(who) });

function loginClaude(w: World, who: string, rev = 1): void {
  writeJson(join(w.claudeDir, ".credentials.json"), {
    claudeAiOauth: claudeOauth(who, rev),
    mcpOAuth: { server: "keep-me" },
  });
  writeJson(w.claudeConfig, { numStartups: 7, projects: { "/x": {} }, oauthAccount: claudeAccount(who) });
}

function idToken(email: string): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ email })}.sig`;
}

const codexAuth = (who: string, rev = 1) => ({
  auth_mode: "chatgpt",
  OPENAI_API_KEY: null,
  tokens: {
    id_token: idToken(`${who}@example.com`),
    access_token: `cx-access-${who}-${rev}`,
    refresh_token: `cx-refresh-${who}-${rev}`,
    account_id: `acct-${who}`,
  },
  last_refresh: "2026-12-01T00:00:00Z",
});

function loginCodex(w: World, who: string, rev = 1): void {
  writeJson(join(w.codexDir, "auth.json"), codexAuth(who, rev));
}

function profilePath(w: World, provider: string, name: string): string {
  return join(w.store, provider, `${name}.json`);
}

function seedProfile(w: World, provider: string, name: string, material: unknown): void {
  mkdirSync(join(w.store, provider), { recursive: true });
  writeFileSync(profilePath(w, provider, name), JSON.stringify(material));
}

const TOKEN = /sk-(access|refresh)|cx-(access|refresh)/;

function run(w: World, args: string[]): { status: number | null; data: any; error: any; stdout: string } {
  const r = runCli(["agent", "account", ...args, "--json"], { env: w.env });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  expect(stdout + stderr).not.toMatch(TOKEN);
  return {
    status: r.status,
    stdout,
    data: stdout ? JSON.parse(stdout).data : undefined,
    error: stderr.trim() ? JSON.parse(stderr.trim().split("\n").pop()!).error : undefined,
  };
}

const mode = (path: string) => statSync(path).mode & 0o777;

describe("save", () => {
  it("copies the live claude login verbatim to a profile named by its email, mode 600 in a 700 directory", () => {
    const w = makeWorld();
    loginClaude(w, "me");
    const r = run(w, ["save", "claude"]);
    expect(r.status).toBe(0);
    expect(r.data).toEqual({ provider: "claude", name: "me@example.com", email: "me@example.com" });
    const path = profilePath(w, "claude", "me@example.com");
    expect(readJson(path)).toEqual(claudeProfile("me"));
    expect(mode(path)).toBe(0o600);
    expect(mode(join(w.store, "claude"))).toBe(0o700);
    expect(mode(w.store)).toBe(0o700);
  });

  it("updates the profile that holds the same identity, whatever its name", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me", 1));
    loginClaude(w, "me", 2);
    expect(run(w, ["save", "claude"]).data.name).toBe("me");
    expect(readJson(profilePath(w, "claude", "me"))).toEqual(claudeProfile("me", 2));
    expect(existsSync(profilePath(w, "claude", "me@example.com"))).toBe(false);
  });

  it("adds an account id suffix when another account holds the email's name", () => {
    const w = makeWorld();
    const other = { claudeAiOauth: claudeOauth("other"), oauthAccount: { accountUuid: "uuid-other", emailAddress: "me@example.com" } };
    seedProfile(w, "claude", "me@example.com", other);
    loginClaude(w, "me");
    expect(run(w, ["save", "claude"]).data.name).toBe("me@example.com~uuid-me");
    expect(readJson(profilePath(w, "claude", "me@example.com"))).toEqual(other);
    expect(readJson(profilePath(w, "claude", "me@example.com~uuid-me"))).toEqual(claudeProfile("me"));
  });

  it("lowercases the email and replaces characters a name cannot hold", () => {
    const w = makeWorld();
    writeJson(join(w.claudeDir, ".credentials.json"), { claudeAiOauth: claudeOauth("me") });
    writeJson(w.claudeConfig, { oauthAccount: { accountUuid: "uuid-me", emailAddress: "Me.X+1'@Example.com" } });
    expect(run(w, ["save", "claude"]).data.name).toBe("me.x+1_@example.com");
  });

  it("names a login without an email by its account id", () => {
    const w = makeWorld();
    const auth = codexAuth("me");
    writeJson(join(w.codexDir, "auth.json"), { ...auth, tokens: { ...auth.tokens, id_token: "x.e30.sig" } });
    expect(run(w, ["save", "codex"]).data.name).toBe("acct-me");
  });

  it("fails when there is no live login", () => {
    const w = makeWorld();
    // On macOS the login can be in the keychain, which yaco does not read.
    expect(run(w, ["save", "claude"]).error.code).toBe(process.platform === "darwin" ? "ENV" : "NOT_FOUND");
  });

  it("copies the whole codex auth.json", () => {
    const w = makeWorld();
    loginCodex(w, "me");
    expect(run(w, ["save", "codex"]).status).toBe(0);
    expect(readJson(profilePath(w, "codex", "me@example.com"))).toEqual(codexAuth("me"));
  });
});

describe("list", () => {
  it("marks the profile whose identity is live and shows emails", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    seedProfile(w, "claude", "yemin", claudeProfile("yemin"));
    loginClaude(w, "yemin");
    const r = run(w, ["list", "claude"]);
    expect(r.data).toEqual([
      {
        provider: "claude",
        live: { email: "yemin@example.com", profile: "yemin" },
        accounts: [
          { name: "me", active: false },
          { name: "yemin", active: true },
        ],
      },
    ]);
  });

  it("flags a live login that has no profile", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me"));
    loginCodex(w, "new");
    const [entry] = run(w, ["list", "codex"]).data;
    expect(entry.live).toEqual({ email: "new@example.com" });
    expect(entry.accounts).toEqual([{ name: "me", active: false }]);
  });

  it("lists every provider, with a logged-out one as live: null", () => {
    const w = makeWorld();
    loginClaude(w, "me");
    const r = run(w, ["list"]);
    expect(r.data.map((e: any) => e.provider)).toEqual(["claude", "codex"]);
    expect(r.data[1]).toEqual({ provider: "codex", live: null, accounts: [] });
  });

  it("reports an unreadable live login per provider without failing the list", () => {
    const w = makeWorld();
    writeJson(join(w.claudeDir, ".credentials.json"), {});
    writeFileSync(join(w.claudeDir, ".credentials.json"), "{not json");
    loginCodex(w, "me");
    const r = run(w, ["list"]);
    expect(r.status).toBe(0);
    expect(r.data[0].error.code).toBe("ENV");
    expect(r.data[1].live).toEqual({ email: "me@example.com" });
  });
});

describe("use", () => {
  it("is a no-op when the target is already live", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    loginClaude(w, "me");
    const before = readFileSync(join(w.claudeDir, ".credentials.json"), "utf8");
    const r = run(w, ["use", "claude", "me"]);
    expect(r.status).toBe(0);
    expect(r.data).toMatchObject({ provider: "claude", active: "me", changed: false });
    expect(readFileSync(join(w.claudeDir, ".credentials.json"), "utf8")).toBe(before);
  });

  it("saves the live login back to its own profile, then writes the target live", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me", 1));
    seedProfile(w, "claude", "yemin", claudeProfile("yemin", 1));
    loginClaude(w, "me", 2); // the provider rotated the live tokens
    const r = run(w, ["use", "claude", "yemin"]);
    expect(r.status).toBe(0);
    expect(r.data).toMatchObject({ provider: "claude", active: "yemin", previous: "me", changed: true });
    expect(r.data.notice).toContain("next request");

    expect(readJson(profilePath(w, "claude", "me"))).toEqual(claudeProfile("me", 2));
    const creds = readJson(join(w.claudeDir, ".credentials.json"));
    expect(creds).toEqual({ claudeAiOauth: claudeOauth("yemin"), mcpOAuth: { server: "keep-me" } });
    expect(readJson(w.claudeConfig)).toEqual({
      numStartups: 7,
      projects: { "/x": {} },
      oauthAccount: claudeAccount("yemin"),
    });
    expect(mode(join(w.claudeDir, ".credentials.json"))).toBe(0o600);
  });

  it("uses ~/.claude.json when CLAUDE_CONFIG_DIR is unset", () => {
    const w = makeWorld({ defaultClaudeDir: true });
    seedProfile(w, "claude", "me", claudeProfile("me"));
    seedProfile(w, "claude", "yemin", claudeProfile("yemin"));
    loginClaude(w, "me");
    expect(run(w, ["use", "claude", "yemin"]).status).toBe(0);
    expect(readJson(join(w.root, ".claude.json")).oauthAccount).toEqual(claudeAccount("yemin"));
    expect(readJson(join(w.root, ".claude.json")).numStartups).toBe(7);
  });

  it("saves a live login that has no profile under its email, then switches", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "yemin", claudeProfile("yemin"));
    loginClaude(w, "me");
    const r = run(w, ["use", "claude", "yemin"]);
    expect(r.data).toMatchObject({ active: "yemin", previous: "me@example.com", changed: true });
    expect(readJson(profilePath(w, "claude", "me@example.com"))).toEqual(claudeProfile("me"));
    expect(readJson(w.claudeConfig).oauthAccount).toEqual(claudeAccount("yemin"));
  });

  it("takes a unique prefix of a name", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me@example.com", claudeProfile("me"));
    seedProfile(w, "claude", "yemin@example.com", claudeProfile("yemin"));
    loginClaude(w, "me");
    expect(run(w, ["use", "claude", "yem"]).data).toMatchObject({ active: "yemin@example.com", changed: true });
  });

  it("refuses a prefix that matches more than one name", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me1", claudeProfile("me"));
    seedProfile(w, "claude", "me2", claudeProfile("yemin"));
    loginClaude(w, "me");
    const r = run(w, ["use", "claude", "me"]);
    expect(r.error.code).toBe("INVALID");
    expect(r.error.message).toContain("me1, me2");
  });

  it("writes the target when logged out", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me"));
    const r = run(w, ["use", "codex", "me"]);
    expect(r.status).toBe(0);
    expect(r.data).toMatchObject({ active: "me", changed: true });
    expect(r.data.previous).toBeUndefined();
    expect(readJson(join(w.codexDir, "auth.json"))).toEqual(codexAuth("me"));
    expect(mode(join(w.codexDir, "auth.json"))).toBe(0o600);
  });

  it("fails with ENV on a corrupt live login", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me"));
    mkdirSync(w.codexDir, { recursive: true });
    writeFileSync(join(w.codexDir, "auth.json"), "{not json");
    expect(run(w, ["use", "codex", "me"]).error.code).toBe("ENV");
  });

  it("fails with ENV on a live login without an identity", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me"));
    writeJson(join(w.codexDir, "auth.json"), { auth_mode: "apikey", OPENAI_API_KEY: "x" });
    expect(run(w, ["use", "codex", "me"]).error.code).toBe("ENV");
  });

  it("fails with NOT_FOUND on a missing target and lists the profiles", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    loginClaude(w, "me");
    const r = run(w, ["use", "claude", "ghost"]);
    expect(r.error.code).toBe("NOT_FOUND");
    expect(r.error.message).toContain("me");
  });

  it("switches codex and saves the rotated live login back", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me", 1));
    seedProfile(w, "codex", "yemin", codexAuth("yemin", 1));
    loginCodex(w, "me", 3);
    const r = run(w, ["use", "codex", "yemin"]);
    expect(r.data).toMatchObject({ active: "yemin", previous: "me", changed: true });
    expect(readJson(profilePath(w, "codex", "me"))).toEqual(codexAuth("me", 3));
    expect(readJson(join(w.codexDir, "auth.json"))).toEqual(codexAuth("yemin", 1));
  });
});

describe("profile lock", () => {
  function switchWorld(): World {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    seedProfile(w, "claude", "yemin", claudeProfile("yemin"));
    loginClaude(w, "me");
    return w;
  }

  for (const held of ["me", "yemin"]) {
    it(`use fails with LOCK and changes nothing while '${held}' is locked`, () => {
      const w = switchWorld();
      writeFileSync(`${profilePath(w, "claude", held)}.lock`, String(process.pid));
      const r = run(w, ["use", "claude", "yemin"]);
      expect(r.error.code).toBe("LOCK");
      expect(r.error.message).not.toContain("remove");
      expect(readJson(w.claudeConfig).oauthAccount).toEqual(claudeAccount("me"));
      expect(existsSync(`${profilePath(w, "claude", held)}.lock`)).toBe(true);
    });
  }

  it("save fails with LOCK while the profile is locked", () => {
    const w = switchWorld();
    writeFileSync(`${profilePath(w, "claude", "me")}.lock`, String(process.pid));
    expect(run(w, ["save", "claude"]).error.code).toBe("LOCK");
  });

  it("fails closed on a lock left by a dead process, naming it", () => {
    const w = switchWorld();
    const lock = `${profilePath(w, "claude", "me")}.lock`;
    writeFileSync(lock, "2147483646");
    const r = run(w, ["use", "claude", "yemin"]);
    expect(r.error.code).toBe("LOCK");
    expect(r.error.message).toContain(lock);
    expect(existsSync(lock)).toBe(true);
  });

  it("use and save fail with LOCK while the live login is locked", () => {
    const w = switchWorld();
    writeFileSync(join(w.store, "claude", ".live.lock"), String(process.pid));
    expect(run(w, ["use", "claude", "yemin"]).error.code).toBe("LOCK");
    expect(run(w, ["save", "claude"]).error.code).toBe("LOCK");
  });

  it("does not remove a lock that another live process holds", () => {
    const w = switchWorld();
    const lock = `${profilePath(w, "claude", "yemin")}.lock`;
    writeFileSync(lock, String(process.pid));
    run(w, ["use", "claude", "yemin"]);
    expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
  });

  it("use waits for the read of a quota that has the profile, then switches", async () => {
    const w = switchWorld();
    const lock = `${profilePath(w, "claude", "yemin")}.lock`;
    writeFileSync(lock, String(process.pid));
    const child = spawn(process.execPath, [CLI_ENTRY, "agent", "account", "use", "claude", "yemin", "--json"], {
      env: { ...w.env, YACO_ACCOUNT_LOCK_TIMEOUT_MS: "20000" },
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const liveLock = join(w.store, "claude", ".live.lock");
    while (!existsSync(liveLock) && child.exitCode === null) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 200));
    rmSync(lock, { force: true });
    expect(await exited).toBe(0);
    expect(readJson(w.claudeConfig).oauthAccount).toEqual(claudeAccount("yemin"));
  });

  it("save does not write a login that changed during the wait", async () => {
    const w = switchWorld();
    const lock = `${profilePath(w, "claude", "me")}.lock`;
    writeFileSync(lock, String(process.pid));
    const child = spawn(process.execPath, [CLI_ENTRY, "agent", "account", "save", "claude", "--json"], {
      env: { ...w.env, YACO_ACCOUNT_LOCK_TIMEOUT_MS: "20000" },
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const liveLock = join(w.store, "claude", ".live.lock");
    while (!existsSync(liveLock) && child.exitCode === null) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 200));
    loginClaude(w, "me", 2);
    rmSync(lock, { force: true });
    expect(await exited).toBe(1);
    expect(readJson(profilePath(w, "claude", "me"))).toEqual(claudeProfile("me", 1));
    expect(run(w, ["save", "claude"]).status).toBe(0);
    expect(readJson(profilePath(w, "claude", "me"))).toEqual(claudeProfile("me", 2));
  });

  it("a signal during the wait stops the switch and leaves no lock", async () => {
    const w = switchWorld();
    const lock = `${profilePath(w, "claude", "yemin")}.lock`;
    writeFileSync(lock, String(process.pid));
    const child = spawn(process.execPath, [CLI_ENTRY, "agent", "account", "use", "claude", "yemin", "--json"], {
      env: { ...w.env, YACO_ACCOUNT_LOCK_TIMEOUT_MS: "5000" },
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const liveLock = join(w.store, "claude", ".live.lock");
    while (!existsSync(liveLock) && child.exitCode === null) await new Promise((r) => setTimeout(r, 10));
    child.kill("SIGINT");
    rmSync(lock, { force: true }); // Free at once: the signal still comes first.
    expect(await exited).toBe(130);
    expect(readJson(w.claudeConfig).oauthAccount).toEqual(claudeAccount("me"));
    expect(existsSync(liveLock)).toBe(false);
  });

  it("releases both locks after a switch", () => {
    const w = switchWorld();
    expect(run(w, ["use", "claude", "yemin"]).status).toBe(0);
    expect(existsSync(`${profilePath(w, "claude", "me")}.lock`)).toBe(false);
    expect(existsSync(`${profilePath(w, "claude", "yemin")}.lock`)).toBe(false);
  });
});

describe("fail closed", () => {
  it("refuses an incomplete target profile without touching the live login", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    seedProfile(w, "claude", "half", { oauthAccount: claudeAccount("half") });
    loginClaude(w, "me");
    expect(run(w, ["use", "claude", "half"]).error.code).toBe("ENV");
    expect(readJson(join(w.claudeDir, ".credentials.json")).claudeAiOauth).toEqual(claudeOauth("me"));
  });

  it("refuses an expired target, marks it in the list, and does not touch the live login", () => {
    const w = makeWorld();
    const past = Date.now() - 60_000;
    const dated = (who: string, expiresAt: number, refreshTokenExpiresAt: number) => ({
      ...claudeProfile(who),
      claudeAiOauth: { ...claudeOauth(who), expiresAt, refreshTokenExpiresAt },
    });
    seedProfile(w, "claude", "me", dated("me", past, past));
    seedProfile(w, "claude", "old", dated("old", past, past));
    seedProfile(w, "claude", "usable", dated("usable", Date.now() + 3_600_000, past));
    loginClaude(w, "me");

    expect(run(w, ["list", "claude"]).data[0].accounts).toEqual([
      { name: "me", active: true },
      { name: "old", active: false, expired: true },
      { name: "usable", active: false },
    ]);
    const r = run(w, ["use", "claude", "old"]);
    expect(r.error).toMatchObject({ code: "ENV", message: expect.stringContaining("sign in to that account again") });
    expect(readJson(join(w.claudeDir, ".credentials.json")).claudeAiOauth).toEqual(claudeOauth("me"));
    expect(run(w, ["use", "claude", "usable"]).status).toBe(0);
  });

  it("refuses a codex keyring store even beside an old auth.json", () => {
    const w = makeWorld();
    seedProfile(w, "codex", "me", codexAuth("me"));
    loginCodex(w, "me");
    writeFileSync(join(w.codexDir, "config.toml"), "model = 'x'\ncli_auth_credentials_store = 'keyring'\n");
    expect(run(w, ["use", "codex", "me"]).error.code).toBe("ENV");
    expect(run(w, ["list", "codex"]).data[0].error.code).toBe("ENV");
  });

  it("refuses a codex profile with a truncated token set", () => {
    const w = makeWorld();
    const auth = codexAuth("half");
    seedProfile(w, "codex", "half", { ...auth, tokens: { account_id: "acct-half", refresh_token: "cx-refresh-half-1" } });
    expect(run(w, ["use", "codex", "half"]).error.code).toBe("ENV");
    expect(existsSync(join(w.codexDir, "auth.json"))).toBe(false);
  });

  it("reads the store setting only from the top level, quoted key or not", () => {
    const w = makeWorld();
    loginCodex(w, "me");
    writeFileSync(join(w.codexDir, "config.toml"), '"cli_auth_credentials_store" = "auto"\n');
    expect(run(w, ["list", "codex"]).data[0].error.code).toBe("ENV");
    writeFileSync(join(w.codexDir, "config.toml"), '[profiles.x]\ncli_auth_credentials_store = "keyring"\n');
    expect(run(w, ["list", "codex"]).data[0].live).toEqual({ email: "me@example.com" });
  });

  it("re-asserts mode 700 on an existing store", () => {
    const w = makeWorld();
    mkdirSync(join(w.store, "claude"), { recursive: true, mode: 0o755 });
    chmodSync(w.store, 0o755);
    chmodSync(join(w.store, "claude"), 0o755);
    loginClaude(w, "me");
    expect(run(w, ["save", "claude"]).status).toBe(0);
    expect(mode(w.store)).toBe(0o700);
    expect(mode(join(w.store, "claude"))).toBe(0o700);
  });

  it("rolls the credentials back when the claude config write fails", () => {
    const w = makeWorld();
    seedProfile(w, "claude", "me", claudeProfile("me"));
    mkdirSync(w.claudeConfig, { recursive: true }); // unreadable as a file
    expect(run(w, ["use", "claude", "me"]).status).not.toBe(0);
    expect(existsSync(join(w.claudeDir, ".credentials.json"))).toBe(false);
  });
});

describe("argument errors", () => {
  it("rejects an unknown provider and a missing name", () => {
    const w = makeWorld();
    expect(run(w, ["use", "gemini", "x"]).error.code).toBe("INVALID");
    expect(run(w, ["use", "toString", "x"]).error.code).toBe("INVALID");
    expect(run(w, ["use", "claude"]).error.code).toBe("USAGE");
    expect(run(w, ["save", "claude", "me"]).error.code).toBe("USAGE");
    expect(run(w, ["use", "claude", "../x"]).error.code).toBe("INVALID");
    expect(run(w, ["frob"]).error.code).toBe("USAGE");
  });
});
