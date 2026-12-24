/** `yaco agent usage` cache contract.
 *
 *  Hermetic by construction — no network, no `codex` spawn. Every case but those of the
 *  rate limit, which replace `fetch`, runs
 *  against a temp $HOME/$YACO_HOME whose Claude credential file holds an
 *  already-expired token, so the probe fails locally before it can reach the
 *  network. That makes the outcome a proof of which path ran:
 *
 *    - success  ⇒ the cache was served, because a probe would have failed;
 *    - "expired" error ⇒ the cache was rejected and the probe was attempted.
 *
 *  The credential file still exists in both cases, so the cache's account
 *  binding has a real generation to compare against.
 */
import { describe, it, expect, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../../../helpers/cli-process.ts";
const TMP: string[] = [];
afterAll(() => {
  for (const dir of TMP) rmSync(dir, { recursive: true, force: true });
});

interface Home {
  home: string;
  yacoHome: string;
  /** mtime of the credential file, or undefined when there is no file. */
  generation: number | undefined;
}

function makeHome(opts: { credentials: boolean }): Home {
  const home = mkdtempSync(join(tmpdir(), "yaco-usage-cache-"));
  TMP.push(home);
  const yacoHome = join(home, ".yaco");
  mkdirSync(join(yacoHome, "cache"), { recursive: true });

  let generation: number | undefined;
  if (opts.credentials) {
    const dir = join(home, ".claude");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, ".credentials.json");
    writeFileSync(
      path,
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "not-a-real-token",
          subscriptionType: "max",
          // Already expired: the probe fails before any network call.
          expiresAt: Date.now() - 3_600_000,
        },
      }),
    );
    generation = statSync(path).mtimeMs;
  }
  return { home, yacoHome, generation };
}

function seedCache(home: Home, entry: Record<string, unknown>): void {
  writeFileSync(join(home.yacoHome, "cache", "usage-claude.json"), JSON.stringify(entry));
}

function runUsage(home: Home): { status: number | null; stdout: string; stderr: string } {
  const r = runCli(["agent", "usage", "claude", "--json"], { env: { ...process.env, NO_COLOR: "1", HOME: home.home, YACO_HOME: home.yacoHome } });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const WINDOWS = [{ window: "weekly", percent: 42, resetsAt: "2026-07-30T02:57:02.000Z" }];

function entryFor(home: Home, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    credentialGeneration: home.generation ?? 0,
    checkedAt: new Date().toISOString(),
    plan: "max",
    windows: WINDOWS,
    ...overrides,
  };
}

/** The probe ran: proof the cache entry was not served. */
function expectProbed(home: Home): void {
  const { status, stdout, stderr } = runUsage(home);
  expect(stdout).toBe("");
  expect(status).not.toBe(0);
  expect(stderr).toContain("ENV");
}

describe("cache hits", () => {
  it("serves a fresh entry without probing the provider", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home));
    const { status, stdout } = runUsage(home);
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      ok: true,
      data: [{ provider: "claude", plan: "max", windows: WINDOWS, checkedAt: expect.any(String) }],
    });
  });

  it("does not echo unknown keys smuggled into a cache entry", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home, { accessToken: "leaked-value", extra: { a: 1 } }));
    const { status, stdout } = runUsage(home);
    expect(status).toBe(0);
    expect(stdout).not.toContain("leaked-value");
    expect(stdout).not.toContain("extra");
    // The account binding is internal bookkeeping, not output.
    expect(stdout).not.toContain("credentialGeneration");
  });

  it("is bypassed by --fresh", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home));
    const r = runCli(["agent", "usage", "claude", "--fresh", "--json"], { env: { ...process.env, NO_COLOR: "1", HOME: home.home, YACO_HOME: home.yacoHome } });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("expired");
  });
});

describe("cache misses", () => {
  it("rejects an entry older than the TTL", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home, { checkedAt: new Date(Date.now() - 600_000).toISOString() }));
    expectProbed(home);
  });

  it("rejects an entry stamped in the future rather than serving it", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home, { checkedAt: new Date(Date.now() + 600_000).toISOString() }));
    expectProbed(home);
  });

  it("rejects an entry fetched under different credentials", () => {
    const home = makeHome({ credentials: true });
    seedCache(home, entryFor(home, { credentialGeneration: (home.generation ?? 0) + 5_000 }));
    expectProbed(home);
  });

  it("ignores the cache entirely when no credential file exists to bind to", () => {
    // Keyring / ephemeral credential stores: identity cannot be established, so
    // a perfectly well-formed entry must not be trusted to belong to this
    // account. The probe runs and fails on the missing file.
    const home = makeHome({ credentials: false });
    seedCache(home, entryFor(home));
    const { status, stderr } = runUsage(home);
    expect(status).not.toBe(0);
    expect(stderr).toContain("credentials not found");
  });

  it("rejects malformed and out-of-range entries instead of serving them", () => {
    for (const broken of [
      { windows: null },
      { windows: [{ window: "weekly" }] },
      { windows: [{ window: 7, percent: 1 }] },
      { windows: [{ window: "weekly", percent: "42" }] },
      // Values, not just types — a negative percentage, a blank window name,
      // and a reset time that would render as NaN.
      { windows: [{ window: "weekly", percent: -5 }] },
      { windows: [{ window: "   ", percent: 42 }] },
      { windows: [{ window: "weekly", percent: 42, resetsAt: "not-a-date" }] },
      { checkedAt: 12345 },
    ]) {
      const home = makeHome({ credentials: true });
      seedCache(home, entryFor(home, broken));
      expectProbed(home);
    }
  });

  it("rejects a torn file instead of crashing on it", () => {
    const home = makeHome({ credentials: true });
    writeFileSync(join(home.yacoHome, "cache", "usage-claude.json"), '{"windows":[{"win');
    expectProbed(home);
  });
});

describe("a rate limit", () => {
  /** A signed-in home whose endpoint answers 429, and the count of the requests to it. */
  function limitedHome(retryAfter?: string) {
    const home = makeHome({ credentials: true });
    const credentials = join(home.home, ".claude", ".credentials.json");
    writeFileSync(credentials, JSON.stringify({ claudeAiOauth: { accessToken: "not-a-real-token" } }));
    const calls = join(home.home, "calls");
    const mock = join(home.home, "fetch.mjs");
    const open = join(home.home, "open");
    writeFileSync(mock, `import { appendFileSync, existsSync } from "node:fs";
globalThis.fetch = async () => {
  appendFileSync(${JSON.stringify(calls)}, "x");
  if (existsSync(${JSON.stringify(open)})) return Response.json({ limits: [{ group: "weekly", percent: 42 }] });
  return new Response("{}", { status: 429, headers: ${JSON.stringify(retryAfter ? { "retry-after": retryAfter } : {})} });
};`);
    const read = (...flags: string[]): string => {
      const env = { ...process.env, HOME: home.home, YACO_HOME: home.yacoHome, NODE_OPTIONS: `--import=${mock}` };
      const { status, stderr } = runCli(["agent", "usage", "claude", "--json", ...flags], { env });
      return status === 0 ? "ok" : JSON.parse(stderr).error.code;
    };
    const requests = (): number => (existsSync(calls) ? readFileSync(calls, "utf-8").length : 0);
    const end = (): void => writeFileSync(open, "");
    const dropCache = (): void => rmSync(join(home.yacoHome, "cache", "usage-claude.json"));
    return { read, requests, credentials, end, dropCache };
  }

  it.each([undefined, "120"])("sends no request before it ends (Retry-After: %s)", (retryAfter) => {
    const { read, requests } = limitedHome(retryAfter);
    expect([read(), read(), read()]).toEqual(["RATE_LIMIT", "RATE_LIMIT", "RATE_LIMIT"]);
    expect(requests()).toBe(1);
  });

  it("does not hold back --fresh, another login, or a read after it", () => {
    const { read, requests, credentials } = limitedHome();
    read();
    read("--fresh");
    expect(requests()).toBe(2);
    utimesSync(credentials, new Date(), new Date(Date.now() - 60_000));
    read();
    expect(requests()).toBe(3);

    const over = limitedHome("0");
    over.read();
    over.read();
    expect(over.requests()).toBe(2);
  });

  it("ends with the first answer", () => {
    const { read, end, dropCache } = limitedHome();
    read();
    end();
    expect(read("--fresh")).toBe("ok");
    dropCache();
    expect(read()).toBe("ok");
  });
});

describe("the last numbers, when the provider gives no new ones", () => {
  const HOUR = 3_600_000;
  const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

  /** A signed-in home with an old cache entry, and `fetch` replaced by `body`. */
  function read(body: string, overrides: Record<string, unknown> = {}, expiresAt?: number) {
    const home = makeHome({ credentials: true });
    const credentials = join(home.home, ".claude", ".credentials.json");
    writeFileSync(credentials, JSON.stringify({ claudeAiOauth: { accessToken: "not-a-real-token", expiresAt } }));
    const mock = join(home.home, "fetch.mjs");
    writeFileSync(mock, `globalThis.fetch = async () => { ${body} };`);
    const entry = entryFor(home, {
      credentialGeneration: statSync(credentials).mtimeMs,
      checkedAt: ago(HOUR),
      windows: [{ window: "weekly", percent: 42, resetsAt: ago(-HOUR) }, { window: "session", percent: 90, resetsAt: ago(60_000) }],
      ...overrides,
    });
    seedCache(home, entry);
    const env = { ...process.env, HOME: home.home, YACO_HOME: home.yacoHome, NODE_OPTIONS: `--import=${mock}` };
    const r = runCli(["agent", "usage", "claude", "--json"], { env });
    return { status: r.status, entry, data: r.status === 0 ? JSON.parse(r.stdout).data[0] : undefined };
  }

  it.each([
    ["RATE_LIMIT", `return new Response("{}", { status: 429 });`],
    ["IO", `return new Response("{}", { status: 503 });`],
    ["IO", `throw new TypeError("fetch failed");`],
  ])("come with the error and their own time (%s)", (code, body) => {
    const { data, entry } = read(body);
    expect(data).toMatchObject({ plan: "max", checkedAt: entry["checkedAt"], error: { code } });
    // The session window has started again, so its number is not true any more.
    expect(data.windows).toEqual([{ window: "weekly", percent: 42, resetsAt: expect.any(String) }]);
  });

  it("do not come from a day ago, from another login, or after a sign-out", () => {
    const limited = `return new Response("{}", { status: 429 });`;
    expect(read(limited, { checkedAt: ago(25 * HOUR) }).status).not.toBe(0);
    expect(read(limited, { credentialGeneration: 1 }).status).not.toBe(0);
    expect(read(`return new Response("{}", { status: 401 });`).status).not.toBe(0);
    expect(read(limited, {}, Date.now() - 1).status).not.toBe(0);
  });
});
