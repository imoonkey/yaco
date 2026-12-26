/** `yaco agent usage <provider> --account <name>` — quota of a saved profile.
 *
 *  Hermetic: a temp root holds HOME, YACO_HOME, CLAUDE_CONFIG_DIR, CODEX_HOME
 *  and TMPDIR, and fake `claude` / `codex` executables lead PATH. The fakes
 *  "refresh" by copying a rotated login into the home they were pointed at,
 *  and log that home and its mode, so a test can see where the probe ran.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spawn, spawnSync } from "node:child_process";
import { CLI_ENTRY, runCli } from "../../../helpers/cli-process.ts";

const ACCOUNTS = new URL("../../../../src/lib/core/agent/accounts.ts", import.meta.url).href;

const TMP: string[] = [];
afterAll(() => {
  for (const dir of TMP) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface World {
  root: string;
  env: Record<string, string>;
  tmp: string;
  log: string;
  store: string;
}

function idToken(email: string): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ email })}.sig`;
}

const codexAuth = (who: string, rev = 1) => ({
  auth_mode: "chatgpt",
  tokens: {
    id_token: idToken(`${who}@example.com`),
    access_token: `cx-access-${who}-${rev}`,
    refresh_token: `cx-refresh-${who}-${rev}`,
    account_id: `acct-${who}`,
  },
  last_refresh: "2026-12-01T00:00:00Z",
});

const claudeProfile = (who: string, rev = 1, expiresAt = 4_102_444_800_000) => ({
  claudeAiOauth: { accessToken: `sk-access-${who}-${rev}`, refreshToken: `sk-refresh-${who}-${rev}`, expiresAt },
  oauthAccount: { accountUuid: `uuid-${who}`, emailAddress: `${who}@example.com` },
});

const RATE_LIMITS = JSON.stringify({
  id: 2,
  result: {
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_900_000_000 },
      planType: "plus",
    },
  },
});

/** A codex that logs its home, then "refreshes" (rotated.json → auth.json), then answers or dies. */
function codexScript(w: World, answer: boolean): string {
  return (
    "#!/bin/sh\n" +
    `echo "codex $CODEX_HOME $(ls -ld "$CODEX_HOME" | cut -c1-10)" >> ${w.log}\n` +
    `case "$CODEX_HOME" in ${w.tmp}/*) cp ${w.root}/rotated-codex.json "$CODEX_HOME/auth.json";; esac\n` +
    (answer
      ? "read -r _line\n" + `echo '{"id":1,"result":{}}'\n` + `echo '${RATE_LIMITS}'\n` + "cat > /dev/null\n"
      : "echo 'refresh blew up' >&2\nexit 1\n")
  );
}

/** A claude whose `auth status` "refreshes" the temp home it was pointed at. */
function claudeScript(w: World): string {
  return (
    "#!/bin/sh\n" +
    `echo "claude $* $CLAUDE_CONFIG_DIR $(ls -ld "$CLAUDE_CONFIG_DIR" | cut -c1-10)" >> ${w.log}\n` +
    `cp ${w.root}/rotated-claude.json "$CLAUDE_CONFIG_DIR/.credentials.json"\n`
  );
}

function makeWorld(): World {
  const root = mkdtempSync(join(tmpdir(), "yaco-usage-account-"));
  TMP.push(root);
  const bin = join(root, "bin");
  const tmp = join(root, "tmp");
  mkdirSync(bin);
  mkdirSync(tmp);
  const w: World = {
    root,
    tmp,
    log: join(root, "calls.log"),
    store: join(root, ".yaco", "accounts"),
    env: {
      ...(process.env as Record<string, string>),
      NO_COLOR: "1",
      YACO_ACCOUNT_LOCK_TIMEOUT_MS: "100",
      HOME: root,
      YACO_HOME: join(root, ".yaco"),
      CODEX_HOME: join(root, "codex"),
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      TMPDIR: tmp,
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
    },
  };
  fake(w, "codex", codexScript(w, true));
  fake(w, "claude", claudeScript(w));
  return w;
}

function fake(w: World, name: string, script: string): void {
  const path = join(w.root, "bin", name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function put(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

const profile = (w: World, provider: string, name: string) => join(w.store, provider, `${name}.json`);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const calls = (w: World) => (existsSync(w.log) ? readFileSync(w.log, "utf8").trim().split("\n") : []);

function usage(w: World, args: string[]): { status: number | null; data: any; error: any } {
  const r = runCli(["agent", "usage", ...args, "--json"], { env: w.env });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  expect(out).not.toMatch(/sk-(access|refresh)|cx-(access|refresh)/);
  return {
    status: r.status,
    data: r.stdout ? JSON.parse(r.stdout).data : undefined,
    error: r.stderr?.trim() ? JSON.parse(r.stderr.trim().split("\n").pop()!).error : undefined,
  };
}

/** Live codex login `me` (saved) plus an inactive saved `friend`. */
function codexWorld(): World {
  const w = makeWorld();
  put(join(w.env["CODEX_HOME"]!, "auth.json"), codexAuth("me"));
  put(profile(w, "codex", "me"), codexAuth("me"));
  put(profile(w, "codex", "friend"), codexAuth("friend", 1));
  put(join(w.root, "rotated-codex.json"), codexAuth("friend", 2));
  return w;
}

/** The same for claude. macOS needs the live login: without its file yaco looks for no saved account. */
function claudeWorld(): World {
  const w = makeWorld();
  const { claudeAiOauth, oauthAccount } = claudeProfile("me");
  put(join(w.env["CLAUDE_CONFIG_DIR"]!, ".credentials.json"), { claudeAiOauth });
  put(join(w.env["CLAUDE_CONFIG_DIR"]!, ".claude.json"), { oauthAccount });
  put(profile(w, "claude", "me"), claudeProfile("me"));
  put(profile(w, "claude", "friend"), claudeProfile("friend", 1));
  put(join(w.root, "rotated-claude.json"), { claudeAiOauth: claudeProfile("friend", 2).claudeAiOauth });
  return w;
}

const until = (isTrue: () => boolean) => vi.waitFor(() => expect(isTrue()).toBe(true), { timeout: 30_000, interval: 20 });

describe("inactive profile", () => {
  it("probes in a private temp home, writes the rotated login back, and removes the home", () => {
    const w = codexWorld();
    const r = usage(w, ["codex", "--account", "friend"]);
    expect(r.status).toBe(0);
    expect(r.data).toEqual([
      expect.objectContaining({ provider: "codex", account: "friend", plan: "plus", windows: [expect.objectContaining({ window: "5h", percent: 42 })] }),
    ]);
    const [call] = calls(w);
    expect(call).toMatch(new RegExp(`^codex ${w.tmp}/yaco-account-codex-\\S+ drwx------$`));
    expect(readJson(profile(w, "codex", "friend"))).toEqual(codexAuth("friend", 2));
    expect(readdirSync(w.tmp)).toEqual([]);
    expect(existsSync(`${profile(w, "codex", "friend")}.lock`)).toBe(false);
    expect(readJson(join(w.env["CODEX_HOME"]!, "auth.json"))).toEqual(codexAuth("me"));
  });

  it("serves a per-account cache keyed by the profile's mtime", () => {
    const w = codexWorld();
    expect(usage(w, ["codex", "--account", "friend"]).status).toBe(0);
    fake(w, "codex", codexScript(w, false));
    const cached = usage(w, ["codex", "--account", "friend"]);
    expect(cached.status).toBe(0);
    expect(cached.data[0].account).toBe("friend");
    expect(calls(w)).toHaveLength(1);

    // The live account's cache is a different entry.
    expect(usage(w, ["codex"]).error.code).toBe("ENV");

    const future = new Date(Date.now() + 5_000);
    utimesSync(profile(w, "codex", "friend"), future, future);
    expect(usage(w, ["codex", "--account", "friend"]).error.code).toBe("ENV");
  });

  it("writes the rotated login back and removes the home when the probe fails", () => {
    const w = codexWorld();
    fake(w, "codex", codexScript(w, false));
    const r = usage(w, ["codex", "--account", "friend"]);
    expect(r.error.code).toBe("ENV");
    expect(r.error.message).toContain("refresh blew up");
    expect(readJson(profile(w, "codex", "friend"))).toEqual(codexAuth("friend", 2));
    expect(readdirSync(w.tmp)).toEqual([]);
  });

  it("refreshes claude through `claude auth status` in the temp home before probing", () => {
    const w = claudeWorld();
    // The "refresh" yields an expired token, so the probe fails before any network call.
    const rotated = claudeProfile("friend", 2, Date.now() - 60_000);
    put(join(w.root, "rotated-claude.json"), { claudeAiOauth: rotated.claudeAiOauth });

    const r = usage(w, ["claude", "--account", "friend"]);
    expect(r.error.code).toBe("ENV");
    expect(r.error.message).toContain("expired");
    expect(calls(w)[0]).toMatch(new RegExp(`^claude auth status ${w.tmp}/yaco-account-claude-\\S+ drwx------$`));
    expect(readJson(profile(w, "claude", "friend"))).toEqual(rotated);
    expect(readdirSync(w.tmp)).toEqual([]);
  });

  it("tells to sign in again for an expired login, without a refresh", () => {
    const w = claudeWorld();
    const past = Date.now() - 60_000;
    const old = claudeProfile("friend", 1, past);
    put(profile(w, "claude", "friend"), { ...old, claudeAiOauth: { ...old.claudeAiOauth, refreshTokenExpiresAt: past } });

    const r = usage(w, ["claude", "--account", "friend"]);
    expect(r.error).toMatchObject({ code: "ENV", message: expect.stringContaining("sign in to that account again") });
    expect(calls(w)).toEqual([]);
  });

  it("keeps the last numbers when the refreshed login gets no answer", () => {
    const w = claudeWorld();
    const checkedAt = new Date(Date.now() - 3_600_000).toISOString();
    put(join(w.root, ".yaco", "cache", "usage-claude@friend.json"), {
      credentialGeneration: 1, checkedAt, windows: [{ window: "weekly", percent: 42 }],
    });
    writeFileSync(join(w.root, "fetch.mjs"), `globalThis.fetch = async () => { throw new TypeError("offline"); };`);
    w.env["NODE_OPTIONS"] = `--import=${join(w.root, "fetch.mjs")}`;

    const r = usage(w, ["claude", "--account", "friend"]);
    expect(r.data).toEqual([
      { provider: "claude", account: "friend", checkedAt, windows: [{ window: "weekly", percent: 42 }], error: { code: "IO", message: expect.stringContaining("offline") } },
    ]);
  });

  it("fails with LOCK while the profile is locked, without probing", () => {
    const w = codexWorld();
    writeFileSync(`${profile(w, "codex", "friend")}.lock`, String(process.pid));
    const r = usage(w, ["codex", "--account", "friend"]);
    expect(r.status).toBe(4);
    expect(r.error.code).toBe("LOCK");
    expect(calls(w)).toEqual([]);
  });
});

describe("two reads of one profile", () => {
  it("the second one waits and takes the numbers of the first", async () => {
    const w = codexWorld();
    fake(w, "codex", codexScript(w, true).replace("read -r _line\n", "read -r _line\nsleep 0.5\n"));
    // Each process stops for a moment after it gives a lock back.
    writeFileSync(join(w.root, "late.mjs"), `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
for (const name of ["rmSync", "unlinkSync"]) {
  const real = fs[name];
  fs[name] = (path, ...rest) => { real(path, ...rest); if (String(path).endsWith(".lock")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); };
}
syncBuiltinESMExports();`);
    w.env["NODE_OPTIONS"] = `--import=${join(w.root, "late.mjs")}`;
    const read = () => {
      const child = spawn(process.execPath, [CLI_ENTRY, "agent", "usage", "codex", "--account", "friend", "--json"], {
        env: { ...w.env, YACO_ACCOUNT_LOCK_TIMEOUT_MS: "20000" },
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      return new Promise<any>((resolve) => child.once("close", () => resolve(out && JSON.parse(out).data[0])));
    };
    const [a, b] = await Promise.all([read(), read()]);
    expect(a.windows).toHaveLength(1);
    expect(b).toEqual(a);
    expect(calls(w)).toHaveLength(1);
  });
});

describe("rate limit of a saved account", () => {
  /** A fetch that logs each request and then answers 429, after a time. */
  function limited(w: World): void {
    writeFileSync(join(w.root, "fetch.mjs"), `import { appendFileSync } from "node:fs";
globalThis.fetch = async () => {
  appendFileSync(${JSON.stringify(join(w.root, "fetches.log"))}, "x");
  await new Promise((r) => setTimeout(r, 300));
  return new Response("", { status: 429, headers: { "retry-after": "600" } });
};`);
    w.env["NODE_OPTIONS"] = `--import=${join(w.root, "fetch.mjs")}`;
  }
  const fetches = (w: World) => readFileSync(join(w.root, "fetches.log"), "utf8").length;

  it("holds back a read that waited for the first one, also after a token refresh", async () => {
    const w = claudeWorld();
    limited(w);
    const read = () => new Promise((resolve) => spawn(process.execPath, [CLI_ENTRY, "agent", "usage", "claude", "--account", "friend", "--json"], {
      env: { ...w.env, YACO_ACCOUNT_LOCK_TIMEOUT_MS: "20000" }, stdio: "ignore",
    }).once("exit", resolve));
    await Promise.all([read(), read()]);
    expect(readJson(profile(w, "claude", "friend"))).toEqual(claudeProfile("friend", 2));
    expect(fetches(w)).toBe(1);
  });

  it("an account that is live now does not obey the limit from before the switch", () => {
    const w = codexWorld();
    put(join(w.root, ".yaco", "cache", "usage-codex@me.json.hold"), { credentialGeneration: 1, until: Date.now() + 600_000 });
    expect(usage(w, ["codex", "--account", "me"]).data[0].windows).toHaveLength(1);
  });

  it("the active account has the last numbers of the live login", () => {
    const w = makeWorld();
    limited(w);
    const home = w.env["CLAUDE_CONFIG_DIR"]!;
    const me = claudeProfile("me");
    put(profile(w, "claude", "me"), me);
    put(join(home, ".credentials.json"), { claudeAiOauth: me.claudeAiOauth });
    put(join(home, ".claude.json"), { oauthAccount: me.oauthAccount });
    const entry = (percent: number, ageMs: number) => ({
      credentialGeneration: statSync(join(home, ".credentials.json")).mtimeMs,
      checkedAt: new Date(Date.now() - ageMs).toISOString(), windows: [{ window: "weekly", percent }],
    });
    put(join(w.root, ".yaco", "cache", "usage-claude.json"), entry(80, 180_000));
    put(join(w.root, ".yaco", "cache", "usage-claude@me.json"), entry(10, 3_600_000));
    const live = usage(w, ["claude"]).data[0];
    expect(live).toMatchObject({ windows: [{ percent: 80 }], error: { code: "RATE_LIMIT" } });
    expect(usage(w, ["claude", "--account", "me"]).data[0]).toEqual({ ...live, account: "me" });
    expect(fetches(w)).toBe(1);
  });
});

describe("signals", () => {
  it("SIGTERM during a probe still writes back, removes the home and unlocks before exiting", async () => {
    const w = codexWorld();
    fake(w, "codex", codexScript(w, true).replace("read -r _line\n", "read -r _line\nsleep 1\n"));
    const child = spawn(process.execPath, [CLI_ENTRY, "agent", "usage", "codex", "--account", "friend", "--json"], { env: w.env });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    await until(() => calls(w).length > 0);
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    expect(readJson(profile(w, "codex", "friend"))).toEqual(codexAuth("friend", 2));
    expect(readdirSync(w.tmp)).toEqual([]);
    expect(existsSync(`${profile(w, "codex", "friend")}.lock`)).toBe(false);
  });
});

describe("a signal to the process group", () => {
  for (const [signal, code] of [["SIGINT", 130], ["SIGHUP", 129]] as const) {
    it(`${signal} during a token refresh still saves the new token and unlocks`, async () => {
      const w = claudeWorld();
      put(join(w.root, "rotated-claude.json"), { claudeAiOauth: claudeProfile("friend", 2, 1).claudeAiOauth });
      fake(w, "claude", claudeScript(w).replace(`cp ${w.root}`, `sleep 0.5\ncp ${w.root}`));
      const child = spawn(process.execPath, [CLI_ENTRY, "agent", "usage", "claude", "--account", "friend", "--json"], {
        env: w.env, stdio: "ignore", detached: true,
      });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      await until(() => calls(w).length > 0);
      process.kill(-child.pid!, signal);
      expect(await exited).toBe(code);
      expect(readJson(profile(w, "claude", "friend"))).toEqual(claudeProfile("friend", 2, 1));
      expect(existsSync(`${profile(w, "claude", "friend")}.lock`)).toBe(false);
      expect(readdirSync(w.tmp)).toEqual([]);
    });
  }
});

const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
const hasUserManager = systemctl("show-environment").status === 0;

describe.skipIf(!hasUserManager)("a stop of the service that yaco runs in", () => {
  /** Like the real CLIs, these stop at SIGTERM also when they inherit an ignored one. */
  const late = (w: World, provider: string, then: string) =>
    `#!${process.execPath}
const fs = require("node:fs");
process.on("SIGTERM", () => process.exit(1));
fs.appendFileSync(${JSON.stringify(w.log)}, "${provider}\\n");
setTimeout(() => {
  fs.copyFileSync(${JSON.stringify(join(w.root, `rotated-${provider}.json`))}, ${then}
}, 1000);
`;

  async function stopDuringRefresh(w: World, provider: string): Promise<void> {
    const unit = `yaco-test-refresh-${process.pid}-${provider}`;
    const env = ["HOME", "YACO_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "TMPDIR", "PATH", "NODE_OPTIONS"]
      .map((key) => `--setenv=${key}=${w.env[key] ?? ""}`);
    try {
      const started = spawnSync("systemd-run", ["--user", "--quiet", "--collect", `--unit=${unit}`, ...env,
        process.execPath, CLI_ENTRY, "agent", "usage", provider, "--account", "friend", "--json"], { encoding: "utf8" });
      expect(started.stderr).toBe("");
      await until(() => calls(w).length > 0);
    } finally {
      systemctl("stop", `${unit}.service`); // returns when the service has no process
    }
    expect(existsSync(`${profile(w, provider, "friend")}.lock`)).toBe(false);
    expect(readdirSync(w.tmp)).toEqual([]);
  }

  it("still saves the token that claude gets, and asks for no quota", async () => {
    const w = claudeWorld();
    writeFileSync(join(w.root, "fetch.mjs"), `import { appendFileSync } from "node:fs";
globalThis.fetch = async () => { appendFileSync(${JSON.stringify(join(w.root, "fetches.log"))}, "x"); throw new TypeError("offline"); };`);
    w.env["NODE_OPTIONS"] = `--import=${join(w.root, "fetch.mjs")}`;
    fake(w, "claude", late(w, "claude", `process.env.CLAUDE_CONFIG_DIR + "/.credentials.json");`));
    await stopDuringRefresh(w, "claude");
    expect(readJson(profile(w, "claude", "friend"))).toEqual(claudeProfile("friend", 2));
    expect(existsSync(join(w.root, "fetches.log"))).toBe(false);
  });

  it("saves the token of a codex that gets no quota, without a long wait", async () => {
    const w = codexWorld();
    fake(w, "codex", late(w, "codex", `process.env.CODEX_HOME + "/auth.json");
  setInterval(() => {}, 1000);`));
    const start = Date.now();
    await stopDuringRefresh(w, "codex");
    expect(Date.now() - start).toBeLessThan(20_000);
    expect(readJson(profile(w, "codex", "friend"))).toEqual(codexAuth("friend", 2));
  });

  it("still saves the token that codex gets", async () => {
    const w = codexWorld();
    fake(w, "codex", late(w, "codex", `process.env.CODEX_HOME + "/auth.json");
  console.log(${JSON.stringify(RATE_LIMITS)});
  process.exit(0);`));
    await stopDuringRefresh(w, "codex");
    expect(readJson(profile(w, "codex", "friend"))).toEqual(codexAuth("friend", 2));
  });
});

describe("active profile", () => {
  it("takes the live path: no temp home is created", () => {
    const w = codexWorld();
    const r = usage(w, ["codex", "--account", "me"]);
    expect(r.status).toBe(0);
    expect(r.data[0].account).toBe("me");
    expect(calls(w)).toHaveLength(1);
    expect(calls(w)[0]!.startsWith(`codex ${w.env["CODEX_HOME"]} `)).toBe(true);
    expect(readdirSync(w.tmp)).toEqual([]);
  });

  it("takes the numbers of the live login from its cache", () => {
    const w = codexWorld();
    const live = usage(w, ["codex"]).data[0];
    expect(usage(w, ["codex", "--account", "me"]).data[0]).toEqual({ ...live, account: "me" });
    expect(calls(w)).toHaveLength(1);
    usage(w, ["codex", "--account", "me", "--fresh"]);
    expect(calls(w)).toHaveLength(2);
  });

  it("discards the numbers when the provider signs in to another account mid-probe", () => {
    const w = codexWorld();
    put(join(w.root, "other.json"), codexAuth("other"));
    fake(w, "codex", codexScript(w, true).replace("read -r _line\n", `cp ${w.root}/other.json "$CODEX_HOME/auth.json"\nread -r _line\n`));
    const r = usage(w, ["codex", "--account", "me"]);
    expect(r.error.code).toBe("CONFLICT");
    expect(existsSync(join(w.env["YACO_HOME"]!, "cache", "usage-codex@me.json"))).toBe(false);
  });

  it("holds the profile lock during the live probe, so a switch cannot slip in", () => {
    const w = codexWorld();
    writeFileSync(`${profile(w, "codex", "me")}.lock`, String(process.pid));
    expect(usage(w, ["codex", "--account", "me"]).error.code).toBe("LOCK");
    expect(calls(w)).toEqual([]);
  });
});

describe("autosave of the live login", () => {
  const live = (w: World) => join(w.env["CODEX_HOME"]!, "auth.json");
  /** Write the live codex login as if the provider did it `ageMs` ago. */
  function login(w: World, material: unknown, ageMs = 60_000): void {
    put(live(w), material);
    const then = new Date(Date.now() - ageMs);
    utimesSync(live(w), then, then);
  }

  it("a switch during a refresh of the live login does not lose the new token", async () => {
    const w = makeWorld();
    w.env["YACO_ACCOUNT_LOCK_TIMEOUT_MS"] = "20000";
    const live = join(w.root, "codex", "auth.json");
    put(live, codexAuth("a"));
    put(profile(w, "codex", "a@example.com"), codexAuth("a"));
    put(profile(w, "codex", "b@example.com"), codexAuth("b"));
    put(join(w.root, "rotated.json"), codexAuth("a", 2));
    // As the real one: it stores a new token only over the login that it refreshed.
    fake(w, "codex", "#!/bin/bash\n" + `cd "${w.root}"; touch began; sleep 1.5\n` +
      "grep -q cx-refresh-a-1 codex/auth.json && cp rotated.json codex/new && mv codex/new codex/auth.json\n" +
      `echo '${RATE_LIMITS}'\ncat > /dev/null\n`);
    const read = spawn(process.execPath, [CLI_ENTRY, "agent", "usage", "codex", "--fresh", "--json"], { env: w.env, stdio: "ignore" });
    const ended = new Promise((resolve) => read.once("exit", resolve));
    await until(() => existsSync(join(w.root, "began")));

    const use = () => runCli(["agent", "account", "use", "codex", "b@example.com", "--json"], { env: w.env });
    const first = use();
    await ended;
    if (first.status !== 0) {
      expect(JSON.parse(first.stderr).error.message).toContain("retry");
      expect(use().status).toBe(0);
    }

    expect(readJson(live).tokens.refresh_token).toBe("cx-refresh-b-1");
    expect(readJson(profile(w, "codex", "a@example.com")).tokens.refresh_token).toBe("cx-refresh-a-2");
  });

  it("creates a profile for a new login", () => {
    const w = codexWorld();
    login(w, codexAuth("new"));
    const r = usage(w, ["codex"]);
    expect(r.data[0].saveError).toBeUndefined();
    expect(readJson(profile(w, "codex", "new@example.com"))).toEqual(codexAuth("new"));
    expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me"));
  });

  it("keeps a login that is then replaced without yaco", () => {
    const w = codexWorld();
    login(w, codexAuth("me", 2));
    usage(w, ["codex"]);
    login(w, codexAuth("new"));
    usage(w, ["codex"]);
    expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me", 2));
    expect(readJson(profile(w, "codex", "new@example.com"))).toEqual(codexAuth("new"));
  });

  it("saves on a cache hit too", () => {
    const w = codexWorld();
    login(w, codexAuth("me", 2));
    usage(w, ["codex"]);
    put(profile(w, "codex", "me"), codexAuth("me", 1));
    usage(w, ["codex"]);
    expect(calls(w)).toHaveLength(1);
    expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me", 2));
  });

  it("saves when the probe fails", () => {
    const w = codexWorld();
    fake(w, "codex", codexScript(w, false));
    login(w, codexAuth("me", 2));
    expect(usage(w, ["codex"]).status).not.toBe(0);
    expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me", 2));
  });

  it("does not write an unchanged login", () => {
    const w = codexWorld();
    login(w, codexAuth("me"));
    const then = new Date(Date.now() - 3_600_000);
    utimesSync(profile(w, "codex", "me"), then, then);
    const before = statSync(profile(w, "codex", "me")).mtimeMs;
    usage(w, ["codex"]);
    expect(statSync(profile(w, "codex", "me")).mtimeMs).toBe(before);
  });

  it("leaves a login that changed in the last seconds for a later read", () => {
    const w = codexWorld();
    login(w, codexAuth("me", 2), 0);
    expect(usage(w, ["codex"]).data[0].saveError).toBeUndefined();
    expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me"));
  });

  for (const [owner, pid, ageMs, message] of [
    ["an operation that runs", process.pid, 0, undefined],
    ["a process that has it for too long", process.pid, 600_000, /in use by process \d+ since .*retry/],
    ["a dead process", 2147483646, 0, /remove the lock file/],
    ["a dead process whose pid is in use again", process.pid, 40 * 86_400_000, /remove the lock file/],
  ] as const) {
    it(`a lock of ${owner}: changes nothing, and ${message ? "the entry says why" : "leaves the save to the next read"}`, () => {
      const w = codexWorld();
      login(w, codexAuth("me", 2));
      const lock = join(w.store, "codex", ".live.lock");
      writeFileSync(lock, String(pid));
      const then = new Date(Date.now() - ageMs);
      utimesSync(lock, then, then);
      if (owner === "a process that has it for too long") fake(w, "ps", "#!/bin/sh\necho 'Thu Jan  1 00:00:00 2026'\n");
      const r = usage(w, ["codex"]);
      expect(r.status).toBe(0);
      expect(r.data[0].windows).toHaveLength(1);
      if (message) expect(r.data[0].saveError).toEqual({ code: "LOCK", message: expect.stringMatching(message) });
      else expect(r.data[0].saveError).toBeUndefined();
      expect(readJson(profile(w, "codex", "me"))).toEqual(codexAuth("me"));
    });
  }

  it("a lock that is released at that moment is not a dead one", async () => {
    const w = codexWorld();
    login(w, codexAuth("me", 2));
    const script = join(w.root, "save.mjs");
    writeFileSync(script, `const { saveAccount } = await import(${JSON.stringify(ACCOUNTS)});
let bad = 0;
for (const end = Date.now() + 2000; Date.now() < end; )
  await saveAccount("codex", 0).catch((e) => { if (!/in use by process/.test(e.message)) { bad++; console.error(e.message); } });
process.exit(bad ? 1 : 0);`);
    const run = () => new Promise((resolve) => {
      let err = "";
      const child = spawn(process.execPath, [script], { env: w.env, stdio: ["ignore", "ignore", "pipe"] });
      child.stderr.on("data", (chunk) => (err = err || String(chunk)));
      child.once("close", (code) => resolve(code === 0 ? "" : err));
    });
    expect(await Promise.all([run(), run(), run()])).toEqual(["", "", ""]);
  });

  it("never saves the claude tokens of one account under another", () => {
    const w = makeWorld();
    const home = w.env["CLAUDE_CONFIG_DIR"]!;
    const saved = claudeProfile("me");
    put(profile(w, "claude", "me"), saved);
    const other = claudeProfile("other", 1, Date.now() - 60_000); // expired: no network call
    put(join(home, ".credentials.json"), { claudeAiOauth: { ...other.claudeAiOauth, accountUuid: "uuid-other" } });
    put(join(home, ".claude.json"), { oauthAccount: saved.oauthAccount });
    const then = new Date(Date.now() - 60_000);
    utimesSync(join(home, ".credentials.json"), then, then);
    expect(usage(w, ["claude"]).error.message).toContain("login not saved");
    expect(readJson(profile(w, "claude", "me"))).toEqual(saved);
  });
});

describe("arguments", () => {
  it("needs exactly one provider and a known profile", () => {
    const w = codexWorld();
    expect(usage(w, ["--account", "friend"]).error.code).toBe("USAGE");
    expect(usage(w, ["codex", "--account"]).error.code).toBe("USAGE");
    expect(usage(w, ["codex", "--account", "ghost"]).error.code).toBe("NOT_FOUND");
    expect(usage(w, ["codex", "--account=friend"]).status).toBe(0);
  });
});
