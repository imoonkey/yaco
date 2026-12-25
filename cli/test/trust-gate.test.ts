/** Startup trust gate (cli-trust-gate).
 *
 *  Two layers:
 *   1. codexHooksAllYacoOwned — the fail-closed security predicate that decides
 *      whether Codex's hooks-review screen may be auto-dismissed. Strict
 *      per-handler canonical-YACO match across ALL effective sources
 *      (hooks.json and inline [hooks] in config.toml, of the home and the project).
 *   2. The interstitial guard path — a matched hooks-review interstitial whose
 *      guard fails writes blocked(trust) and sends NO keys (verified directly
 *      through handleStartupInterstitial, whose blocked branch never touches
 *      tmux), while the trust-FOLDER interstitial stays unguarded.
 *
 *  No module mock here because none is needed: the blocked branch never touches
 *  tmux, so the gate is exercised against real on-disk config under a sandboxed
 *  HOME.
 */
import { execFileSync } from "node:child_process";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  codexHooksAllYacoOwned,
  hookCommand,
} from "../src/lib/core/agent/lifecycle.ts";
import { handleStartupInterstitial } from "../src/commands/agent/start.ts";
import { getProvider } from "../src/lib/core/agent/providers/index.ts";
import { isIdle } from "../src/lib/core/agent/providers/idle.ts";
import { writeState, readState, deleteState, listStateHandles } from "../src/lib/core/agent/session-state.ts";
import type { StartupInterstitial } from "../src/lib/core/agent/providers/types.ts";
import type { SessionState } from "../src/lib/core/agent/model.ts";

const ORIG = {
  HOME: process.env["HOME"],
  SESSIONS: process.env["YACO_AGENT_SESSIONS_DIR"],
};

let sandbox: string;
let home: string;
let projectDir: string;

const CANONICAL = hookCommand("SessionStart"); // <yaco-binary> agent hook-event SessionStart
const FOREIGN = "/usr/local/bin/evil-hook";

function codexDir(root: string): string {
  const dir = join(root, ".codex");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function writeHooksJson(root: string, map: Record<string, unknown>): void {
  writeFileSync(join(codexDir(root), "hooks.json"), JSON.stringify({ hooks: map }, null, 2));
}

function writeRaw(root: string, name: string, body: string): void {
  writeFileSync(join(codexDir(root), name), body);
}

function commandGroup(...commands: string[]): unknown {
  return { hooks: commands.map((command) => ({ type: "command", command })) };
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "yaco-trust-gate-"));
  home = join(sandbox, "home");
  projectDir = join(sandbox, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  process.env["HOME"] = home;
  process.env["YACO_AGENT_SESSIONS_DIR"] = join(sandbox, "sessions");
});

afterEach(() => {
  for (const h of listStateHandles()) deleteState(h);
  if (ORIG.HOME === undefined) delete process.env["HOME"];
  else process.env["HOME"] = ORIG.HOME;
  if (ORIG.SESSIONS === undefined) delete process.env["YACO_AGENT_SESSIONS_DIR"];
  else process.env["YACO_AGENT_SESSIONS_DIR"] = ORIG.SESSIONS;
  rmSync(sandbox, { recursive: true, force: true });
});

// ===========================================================================
// codexHooksAllYacoOwned — fail-closed security predicate
// ===========================================================================

describe("codexHooksAllYacoOwned", () => {
  it("returns true when no Codex hook source exists", () => {
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });

  it("AC1: fully YACO-owned across all sources → true", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL)] });
    writeHooksJson(projectDir, { Stop: [commandGroup(hookCommand("Stop"))] });
    writeRaw(home, "config.toml", "suppress_unstable_features_warning = true\n");
    writeRaw(projectDir, "config.toml", "model = \"o3\"\n");
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });

  it("AC2: a foreign handler in GLOBAL hooks.json → false", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(FOREIGN)] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC2: a foreign handler in PROJECT hooks.json → false", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL)] });
    writeHooksJson(projectDir, { Stop: [commandGroup(FOREIGN)] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a foreign handler in a parent of the session folder → false", () => {
    writeHooksJson(projectDir, { Stop: [commandGroup(FOREIGN)] });
    const folder = join(projectDir, "packages", "a");
    mkdirSync(folder, { recursive: true });
    expect(codexHooksAllYacoOwned(folder)).toBe(false);
  });

  it("a foreign handler in the main checkout of a linked worktree → false", () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", ...args], { cwd: projectDir, stdio: "pipe" });
    const worktree = join(sandbox, "linked");
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", worktree);
    mkdirSync(join(worktree, "a"));
    expect(codexHooksAllYacoOwned(join(worktree, "a"))).toBe(true);
    writeHooksJson(join(projectDir, "a"), { Stop: [commandGroup(FOREIGN)] });
    expect(codexHooksAllYacoOwned(join(worktree, "a"))).toBe(false);
  });

  it("a repository that git cannot read → false", () => {
    writeFileSync(join(projectDir, ".git"), "gitdir: /nowhere\n");
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC2: a foreign handler inline in GLOBAL config.toml → false", () => {
    writeRaw(home, "config.toml",
      ["suppress_unstable_features_warning = true",
       "[[hooks.SessionStart.hooks]]",
       "type = \"command\"",
       `command = "${FOREIGN}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC2: a foreign handler inline in PROJECT config.toml → false", () => {
    writeRaw(projectDir, "config.toml",
      ["[[hooks.Stop.hooks]]",
       "type = \"command\"",
       `command = "${FOREIGN}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("all-YACO inline config.toml → true (per-handler canonical match)", () => {
    writeRaw(home, "config.toml",
      ["[[hooks.SessionStart.hooks]]",
       "type = \"command\"",
       `command = "${CANONICAL}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });

  it("ignores Codex trust bookkeeping ([hooks.state]) and the feature flag", () => {
    // Real config.toml carries `[features] hooks = true` and a `[hooks.state...]`
    // subtree of trusted-hash bookkeeping — neither is a hook definition, so an
    // otherwise all-YACO machine must NOT be blocked by them.
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL)] });
    writeRaw(home, "config.toml",
      ["[features]",
       "hooks = true",
       "",
       "[hooks.state]",
       "",
       "[hooks.state.\"/home/u/.codex/hooks.json:session_start:0:0\"]",
       "trusted_hash = \"sha256:abc\""].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });

  it("AC3: a group mixing a YACO handler with a foreign handler → false", () => {
    // isYacoOwnedGroup would PASS this group (it has one YACO command); the
    // strict per-handler gate must NOT.
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL, FOREIGN)] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC4: an unparseable hooks.json source → false", () => {
    writeRaw(home, "hooks.json", "{ this is not json ");
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a non-command handler type (hooks.json) → false", () => {
    writeHooksJson(home, { SessionStart: [{ hooks: [{ type: "javascript", command: CANONICAL }] }] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a non-command handler type INLINE in config.toml → false", () => {
    // Critical: a non-"command" type carrying the canonical command string must
    // still block — Codex would run it as something other than our command hook.
    writeRaw(home, "config.toml",
      ["[[hooks.SessionStart.hooks]]",
       "type = \"javascript\"",
       `command = "${CANONICAL}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a hook group with no `hooks` array → false", () => {
    // Unexpected group shape must fail closed, not be treated as trusted.
    writeHooksJson(home, { SessionStart: [{}] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a substring-embedded YACO command (foreign wrapper) → false", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(`evil && ${CANONICAL}`)] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("an UNKNOWN event key with a canonical handler (hooks.json) → false", () => {
    // An event YACO never installs is foreign by definition, even with our
    // exact command — block regardless of the canonical command string.
    writeHooksJson(home, { mystery: [commandGroup(CANONICAL)] });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("an UNKNOWN event key with a canonical handler (inline config.toml) → false", () => {
    writeRaw(home, "config.toml",
      ["[[hooks.mystery.hooks]]",
       "type = \"command\"",
       `command = "${CANONICAL}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC4: malformed config.toml → false (unparseable source ⇒ block)", () => {
    writeRaw(home, "config.toml", `model = "unterminated\n[features]\nhooks = true\n`);
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a foreign handler hidden under [hooks.state] → false", () => {
    // The `state` subtree is trust bookkeeping, but it must be VALIDATED, not
    // blindly skipped — a command-shaped entry smuggled under it must block.
    writeRaw(home, "config.toml",
      ["[hooks.state]",
       `hooks = [{ type = "command", command = "${FOREIGN}" }]`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a legit [hooks.state] with only trusted_hash records → true", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL)] });
    writeRaw(home, "config.toml",
      ["[hooks.state]",
       "[hooks.state.\"/h/.codex/hooks.json:session_start:0:0\"]",
       "trusted_hash = \"sha256:abc\"",
       "[hooks.state.\"/h/.codex/hooks.json:stop:0:0\"]",
       "trusted_hash = \"sha256:def\""].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });

  it("AC-shape: hooks.json in the inline-OBJECT shape → false (json wants array)", () => {
    // Even a CANONICAL command must block when the per-source shape is wrong —
    // a foreign hooks.json could otherwise pass by using the object shape.
    writeRaw(home, "hooks.json",
      JSON.stringify({ hooks: { SessionStart: { hooks: [{ type: "command", command: CANONICAL }] } } }));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("AC-shape: inline config.toml in the ARRAY shape → false (toml wants object)", () => {
    writeRaw(home, "config.toml",
      ["[[hooks.SessionStart]]",
       "[[hooks.SessionStart.hooks]]",
       "type = \"command\"",
       `command = "${CANONICAL}"`].join("\n"));
    expect(codexHooksAllYacoOwned(projectDir)).toBe(false);
  });

  it("a disabled foreign handler is skipped → true", () => {
    writeHooksJson(home, {
      SessionStart: [{ hooks: [{ type: "command", command: FOREIGN, enabled: false }] }],
    });
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
  });
});

// ===========================================================================
// Codex interstitial wiring — guards on the two hooks-review screens only
// ===========================================================================

describe("codex hooks-review interstitial wiring", () => {
  const interstitials = getProvider("codex").command.startupInterstitials ?? [];
  const find = (re: RegExp): StartupInterstitial | undefined =>
    interstitials.find((i) => re.test(i.pattern.source));
  const expectHookGate = (i: StartupInterstitial | undefined): void => {
    expect(i?.guard?.(projectDir, [])).toBe(true);
    writeHooksJson(projectDir, { Stop: [commandGroup(FOREIGN)] });
    expect(i?.guard?.(projectDir, [])).toBe(false);
  };

  it("guards the 'Hooks need review' menu with the YACO-owned gate → blocked(trust)", () => {
    const i = find(/Hooks need review/);
    expectHookGate(i);
    expect(i?.blockReason).toBe("trust");
  });

  it("guards the 't trust all' overlay → blocked(trust)", () => {
    const i = find(/t trust all/);
    expect(i?.pattern.test("› PreToolUse   1   0   1\n\n  t trust all · enter review · esc close")).toBe(true);
    expect(i?.keys).toEqual(["t", "Escape"]);
    expectHookGate(i);
    expect(i?.blockReason).toBe("trust");
  });

  it("AC5: the trust-FOLDER interstitial stays unguarded (pure auto-Enter)", () => {
    const i = find(/trust this folder/);
    expect(i?.guard).toBeUndefined();
    expect(i?.blockReason).toBeUndefined();
    expect(i?.keys).toEqual(["Enter"]);
  });
});

// ===========================================================================
// Claude's trust-FOLDER dialog opens on "No, exit". A bare Enter answers "No"
// and the provider exits 1 during bootstrap.
// ===========================================================================

/** Real `claude` trust dialog, as captured from the pane. `❯` marks the cursor. */
const CLAUDE_TRUST_SCREEN = [
  "Accessing workspace:",
  "/home/user/new-project",
  "Quick safety check: Is this a project you created or one you trust?",
  " ❯ No, exit",
  "   Yes, I trust this folder",
  "Enter to confirm · Esc to cancel",
].join("\n");

describe("claude trust-folder interstitial wiring", () => {
  const interstitials = getProvider("claude").command.startupInterstitials ?? [];
  const keysFor = (screen: string) => interstitials.find((x) => x.pattern.test(screen))?.keys;

  // Claude says "repository" in a git repository.
  it.each(["folder", "repository"])("sends an Enter only when 'Yes, I trust this %s' is the selected row", (place) => {
    const screen = CLAUDE_TRUST_SCREEN.replace("trust this folder", `trust this ${place}`);
    expect(keysFor(screen)).toEqual(["Down"]);
    expect(keysFor(screen.replace("❯ No", "  No").replace("  Yes", "❯ Yes"))).toEqual(["Enter"]);
  });
});

// ===========================================================================
// Guard path — a failed gate writes blocked(trust) and sends NO keys
// ===========================================================================

/** Real Codex hooks-review menu, as captured from the pane. `›` marks the cursor. */
const HOOK_REVIEW_SCREEN = [
  "  Hooks need review",
  "  1 hook is new or changed.",
  "  Hooks can run outside the sandbox after you trust them.",
  "",
  "› 1. Review hooks",
  "  2. Trust all and continue",
  "  3. Continue without trusting (hooks won't run)",
  "",
  "  enter confirm · esc skip",
].join("\n");

function startingState(handle: string, sessionPath: string): SessionState {
  return {
    handle,
    provider: "codex",
    sessionPath,
    pid: 1234,
    sessionId: "pending:awaiting-first-prompt",
    status: "starting",
    createdAt: new Date().toISOString(),
  };
}

describe("handleStartupInterstitial guard path", () => {
  it("AC2: a foreign hook → blocked(trust), reports 'blocked', sends no keys", () => {
    // Foreign hook in the (sandboxed) global config → the real gate rejects it.
    writeHooksJson(home, { SessionStart: [commandGroup(FOREIGN)] });
    const handle = "tg-foreign";
    writeState(startingState(handle, projectDir));

    // The blocked branch returns before any sendRawKeys call, so no tmux needed.
    const outcome = handleStartupInterstitial(
      handle,
      HOOK_REVIEW_SCREEN,
      getProvider("codex").command.startupInterstitials ?? [],
      new Map<StartupInterstitial, number>(),
      projectDir,
      [],
    );

    expect(outcome).toBe("blocked");
    const state = readState(handle);
    expect(state?.status).toBe("blocked");
    expect(state?.blockReason).toBe("trust");
  });

  it("a stale trust-folder heading does not send Enter past the hooks guard", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(FOREIGN)] });
    const handle = "tg-stale-folder";
    writeState(startingState(handle, projectDir));
    const menu = HOOK_REVIEW_SCREEN.replace("› 1.", "  1.").replace("  2.", "› 2.");
    const interstitials = getProvider("codex").command.startupInterstitials ?? [];

    expect(handleStartupInterstitial(handle, `Trust this folder?\n${menu}`, interstitials, new Map<StartupInterstitial, number>(), projectDir, [])).toBe("blocked");
    expect(readState(handle)?.blockReason).toBe("trust");
  });

  it.each([
    ["a heading with no menu", "Trust this folder?"],
    ["a closed dialog", "Trust this folder?\n› 1. Trust and continue\n  2. Back"],
    ["a heading, and it starts as the option does,", "Trust this folder?", "› 1. Trust and continue with other tasks"],
    ["other output, and it quotes the dialog,", "", "› Explain Trust this folder? › 1. Trust and continue"],
  ])("a numbered draft below %s gets no keys", (_name, stale, draft = "› 1. list tasks") => {
    const interstitials = getProvider("codex").command.startupInterstitials ?? [];
    expect(handleStartupInterstitial("tg-draft", `${stale}\n${draft}`, interstitials, new Map<StartupInterstitial, number>(), projectDir, [])).toBe("none");
  });

  it("leaves the hooks menu alone when a human moved the cursor to its last row", () => {
    const menu = HOOK_REVIEW_SCREEN.replace("› 1.", "  1.").replace("  3.", "› 3.");
    const interstitials = getProvider("codex").command.startupInterstitials ?? [];

    expect(handleStartupInterstitial("tg-last-row", menu, interstitials, new Map<StartupInterstitial, number>(), projectDir, [])).toBe("none");
    expect(isIdle(menu)).toBe(false);
  });

  it("asks a guard that failed again at the next poll", () => {
    const handle = "tg-throws";
    writeState(startingState(handle, projectDir));
    const guard = (): boolean => { throw new Error("no answer from git"); };
    const interstitials: StartupInterstitial[] = [{ pattern: /Hooks need review/, keys: [], guard }];
    const handled = new Map<StartupInterstitial, number>();
    for (let poll = 0; poll < 2; poll++) {
      expect(() => handleStartupInterstitial(handle, HOOK_REVIEW_SCREEN, interstitials, handled, projectDir, [])).toThrow("no answer");
    }
  });

  it("does not re-handle an already-blocked interstitial on the next poll", () => {
    writeHooksJson(home, { SessionStart: [commandGroup(FOREIGN)] });
    const handle = "tg-once";
    writeState(startingState(handle, projectDir));
    const handled = new Map<StartupInterstitial, number>();
    const interstitials = getProvider("codex").command.startupInterstitials ?? [];

    expect(handleStartupInterstitial(handle, HOOK_REVIEW_SCREEN, interstitials, handled, projectDir, [])).toBe("blocked");
    // Same dialog, next poll: it is marked handled → "none" (no re-write, no keys).
    expect(handleStartupInterstitial(handle, HOOK_REVIEW_SCREEN, interstitials, handled, projectDir, [])).toBe("none");
  });

  it.each([["-C", "/other"], ["-C/other"], ["--cd", "/other"], ["--cd=/other"]])("a start with %s, which gives Codex another folder → blocked", (...args) => {
    const handle = "tg-folder";
    writeState(startingState(handle, projectDir));
    const interstitials = getProvider("codex").command.startupInterstitials ?? [];
    expect(codexHooksAllYacoOwned(projectDir)).toBe(true);
    expect(handleStartupInterstitial(handle, HOOK_REVIEW_SCREEN, interstitials, new Map<StartupInterstitial, number>(), projectDir, args)).toBe("blocked");
  });

  it("a passing guard (all-YACO) reaches the send branch, not blocked", () => {
    // All-YACO config → gate passes → the interstitial is NOT blocked. We use a
    // stub interstitial with no real keys so the send branch performs no tmux IO.
    writeHooksJson(home, { SessionStart: [commandGroup(CANONICAL)] });
    const handle = "tg-owned";
    writeState(startingState(handle, projectDir));
    const stub: StartupInterstitial = {
      pattern: /Hooks need review[\s\S]*Trust all and continue/i,
      keys: [], // empty → send branch is a no-op, no tmux
      guard: codexHooksAllYacoOwned,
      blockReason: "trust",
    };

    const outcome = handleStartupInterstitial(handle, HOOK_REVIEW_SCREEN, [stub], new Map<StartupInterstitial, number>(), projectDir, []);

    expect(outcome).toBe("handled");
    expect(readState(handle)?.status).toBe("starting"); // not blocked
  });
});
