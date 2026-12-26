import { claudeSessionId } from "../session-id.ts";
import { tmuxArg } from "./shell-escape.ts";
import { hasNameFlag, hasPermissionFlag, extractResume, stripResume, withoutFlags } from "./args.ts";
import { claudeHooks } from "./hooks.ts";
import { loggedPermissionMode } from "./claude-mode.ts";
import { claudeOutput } from "./output.ts";
import { claudeProjectMove } from "./project-move.ts";
import { CLAUDE_IDENTITY } from "../provider-catalog.ts";
import type { KnownFlags, TuiProvider } from "./types.ts";

const PERMISSION_FLAGS = [
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
  "--permission-mode",
] as const;

const UNLIMITED = /^--dangerously|bypassPermissions$/;

const RESTORABLE_FLAGS: KnownFlags = {
  "--dangerously-skip-permissions": 0, "--allow-dangerously-skip-permissions": 0, "--permission-mode": 1, "--model": 1, "--effort": 1,
};

const TRUST_ON_NO_PATTERN = /^[ \t]*❯[ \t]*No, exit[ \t]*\n[ \t]*Yes, I trust\b/m;
const TRUST_ON_YES_PATTERN = /^[ \t]*❯[ \t]*Yes, I trust\b/m;
/** A second Enter must not reach what comes after a dialog that is slow to close. */
const TRUST_ENTER_RETRY_MS = 2000;
const INPUT_PROMPT_AFTER_INTERSTITIAL_PATTERN = /^❯/m;

export const claudeProvider: TuiProvider = {
  ...CLAUDE_IDENTITY,

  command: {
    build(args: string[]): string {
      const parts: string[] = ["env", "-u", "CLAUDECODE", "claude"];
      if (!hasPermissionFlag(args, PERMISSION_FLAGS)) {
        parts.push("--dangerously-skip-permissions");
      }
      for (const arg of args) parts.push(tmuxArg(arg));
      return parts.join(" ");
    },

    restorableFlags: RESTORABLE_FLAGS,

    loggedPermissionMode,

    flagsForRestore(flags, mode) {
      if (mode === undefined) return hasPermissionFlag(flags, PERMISSION_FLAGS) && !flags.some((flag) => UNLIMITED.test(flag)) ? [...flags] : null;
      if (mode === "bypassPermissions") return [...flags];
      return [...withoutFlags(flags, PERMISSION_FLAGS, RESTORABLE_FLAGS), "--permission-mode", mode];
    },

    normalizeResumeArgs(args: string[]): string[] {
      const id = extractResume(args);
      if (!id) return [...args];
      return ["--resume", id, ...stripResume(args)];
    },

    normalizeStartArgs(ctx): string[] {
      if (ctx.handle && !hasNameFlag(ctx.args)) {
        return [...ctx.args, "--name", ctx.handle];
      }
      return [...ctx.args];
    },

    postStartInputs(): readonly string[] {
      return [];
    },

    startupInterstitials: [
      // An Enter on "No, exit" ends the provider, so it needs a look at the selected row. Claude
      // draws the dialog a second time about 0.15 s after the first, with "No, exit" selected
      // again, and drops the keys that came before. A second Down goes back to "No, exit".
      { pattern: TRUST_ON_NO_PATTERN, keys: ["Down"], retryMs: 500, skipWhenPattern: INPUT_PROMPT_AFTER_INTERSTITIAL_PATTERN },
      { pattern: TRUST_ON_YES_PATTERN, keys: ["Enter"], retryMs: TRUST_ENTER_RETRY_MS, skipWhenPattern: INPUT_PROMPT_AFTER_INTERSTITIAL_PATTERN },
    ],
  },

  // \s, because a no-break space follows ❯. Not the menu in which Claude asks how to resume a large session.
  idlePatterns: [/^❯\s(?!\s*(?:\d+\.\s*)?Resume (?:from summary|full session))/m],

  sessionId: {
    envKeys: ["CLAUDE_CODE_SESSION_ID"],
    startResolution: "poll-provider-storage",
    resolve: claudeSessionId,
  },

  hooks: claudeHooks(),

  output: claudeOutput(),

  projectMove: claudeProjectMove(),
};
