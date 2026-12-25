/** Codex TUI provider adapter. */

import { resolveSessionId } from "../session-id.ts";
import { shellEscape } from "./shell-escape.ts";
import { hasPermissionFlag, stripNameFlag, extractResume, stripResume } from "./args.ts";
import { codexHooks } from "./hooks.ts";
import { hasCodexName } from "./codex-names.ts";
import { codexOutput } from "./output.ts";
import { codexProjectMove } from "./project-move.ts";
import { codexHooksAllYacoOwned } from "../lifecycle.ts";
import { CODEX_IDENTITY } from "../provider-catalog.ts";
import type { TuiProvider } from "./types.ts";

// If any of these flags is present, don't add the default permission flag.
const PERMISSION_FLAGS = [
  "--yolo",
  "--dangerously-bypass-approvals-and-sandbox",
  "--full-auto",
  "-a",
  "--ask-for-approval",
  "--sandbox",
] as const;

/** The flags that take the next argument as their value. */
const VALUE_FLAGS = [
  "-c", "--config", "--enable", "--disable", "--remote", "--remote-auth-token-env", "--env", "-i", "--image",
  "-m", "--model", "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir",
  "-a", "--ask-for-approval",
] as const;

// Codex needs truecolor advertised so its TUI renders correctly in headless tmux.
const LAUNCH_ENV = "COLORTERM=truecolor";

// Codex draws `›` before its input prompt and before the selected row of a menu
// (`› 1. Trust and continue`). The last one on the screen is the live one.
const CURSOR_PATTERN = /^\s*›/m;
// An input prompt: a `›` that neither is, nor stands above, a numbered menu row.
const IDLE_PROMPT_PATTERN = /^\s*›(?!(?:[\s\S]*^\s*›)?[ \t]*\d+\.\s)/m;

// Trust-folder dialog plus the two hook-review screens Codex shows when the
// installed hook commands change. The folder match ends at its own selected row,
// so Enter can only confirm that row.
const TRUST_PATTERN = /trust this folder[^›]*^[ \t]*›[ \t]*1\.[ \t]*Trust and continue[ \t]*$/im;
const HOOK_REVIEW_PATTERN = /Hooks need review[\s\S]*Trust all and continue/i;
const HOOK_TRUST_OVERLAY_PATTERN = /^\s*t trust all · enter review\b/im;

/** `-C <folder>` and `--cd <folder>` make Codex read the hooks of another folder. */
const FOLDER_FLAG = /^(-C|--cd(=|$))/;
const mayTrustHooks = (sessionPath: string, args: readonly string[]): boolean =>
  !args.some((arg) => FOLDER_FLAG.test(arg)) && codexHooksAllYacoOwned(sessionPath);

export const codexProvider: TuiProvider = {
  ...CODEX_IDENTITY,

  command: {
    valueFlags: VALUE_FLAGS,

    build(args: string[]): string {
      const parts: string[] = ["env", LAUNCH_ENV, "codex", "-c", "features.hooks=true"];
      // One process per session: hooks of a daemon thread run with the daemon's
      // environment, which names the pane of whichever session started it.
      if (!args.includes("--no-daemon")) parts.push("--no-daemon");
      if (!hasPermissionFlag(args, PERMISSION_FLAGS)) {
        parts.push("--yolo");
      }
      for (const arg of args) parts.push(shellEscape(arg));
      return parts.join(" ");
    },

    normalizeResumeArgs(args: string[]): string[] {
      const id = extractResume(args, VALUE_FLAGS);
      if (!id) return [...args];
      return ["resume", id, ...stripResume(args, VALUE_FLAGS)];
    },

    normalizeStartArgs(ctx): string[] {
      // Codex rejects --name; it learns its handle via the post-start /rename.
      return stripNameFlag(ctx.args);
    },

    postStartInputs(ctx): readonly string[] {
      return [`/rename ${ctx.handle}`];
    },

    renameInputs(newHandle: string): readonly string[] {
      return [`/rename ${newHandle}`];
    },

    ranPostStartInputs: ({ handle, createdAt }) => hasCodexName(handle, createdAt),

    startupInterstitials: [
      // Trust-FOLDER is a separate per-path trust mechanism with no foreign-content
      // notion — opening the folder is itself the trust decision. Stays unguarded.
      { pattern: TRUST_PATTERN, keys: ["Enter"], skipWhenPattern: CURSOR_PATTERN },
      // Hooks-review screens are gated by a fail-closed trust predicate: auto-press
      // ONLY when every effective Codex hook is YACO's own canonical command;
      // otherwise the session goes blocked(trust) and waits for a human.
      // Cursor starts on "Review hooks"; Down + Enter picks "Trust all and continue".
      { pattern: HOOK_REVIEW_PATTERN, keys: ["Down", "Enter"], settleMs: 100, skipWhenPattern: CURSOR_PATTERN, guard: mayTrustHooks, blockReason: "trust" },
      // The overlay behind "Review hooks", which an Enter that reaches the menu opens.
      { pattern: HOOK_TRUST_OVERLAY_PATTERN, keys: ["t", "Escape"], settleMs: 300, skipWhenPattern: CURSOR_PATTERN, guard: mayTrustHooks, blockReason: "trust" },
    ],
  },

  detection: {
    idlePatterns: [IDLE_PROMPT_PATTERN],
  },

  terminal: {
    respondToColorQuery: true,
  },

  sessionId: {
    envKeys: ["CODEX_THREAD_ID"],
    startResolution: "state-file-only",
    resolve: (ctx) => resolveSessionId(ctx.pid, "codex", ctx.sessionCreatedMs, ctx.sessionPath),
  },

  hooks: codexHooks(),

  output: codexOutput(),

  projectMove: codexProjectMove(),
};
