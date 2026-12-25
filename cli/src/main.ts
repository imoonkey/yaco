/** An import must never run a command: `bin/yaco.mjs` is the executable, and calls `main`. */

import { parseArgs } from "./lib/core/args.ts";
import { ok, isErr, type Result } from "./lib/core/result.ts";
import { CliError, ErrCode, exitCodeFor, toErr } from "./lib/core/errors.ts";
import { emit } from "./lib/core/json.ts";
import { dual } from "./lib/core/render.ts";
import { packageVersion } from "./package-root.ts";
import { handlePaths } from "./commands/paths.ts";
import { handleAgent, runStart } from "./commands/agent/index.ts";
import { handleTask } from "./commands/task/index.ts";
import { handleSchedule } from "./commands/schedule/index.ts";
import { handleWorktree } from "./commands/worktree/index.ts";
import { handleAlign } from "./commands/align/index.ts";
import { handleInit } from "./commands/init.ts";
import { handleInstall } from "./commands/install.ts";
import { handleUninstall } from "./commands/uninstall.ts";
import { handleDoctor } from "./commands/doctor.ts";
import { handleGate } from "./commands/gate.ts";
import { handleProject } from "./commands/project/index.ts";
import { handlePlan } from "./commands/plan/index.ts";
import { hasProvider, listProviderIds } from "./lib/core/agent/providers/index.ts";

const AREA_HELP = {
  agent: "Start / send / capture / kill / status / rename tmux-backed agent sessions",
  task: "Read and mutate the project task graph",
  worktree: "Create, merge, and clean up git worktrees per task slug",
  schedule: "Start agent sessions at set times: list / add / set / rm / run",
  align: "Drive multi-agent alignment workflows (double-design, align)",
  init: "Initialize a YACO project",
  install: "Set up the provider hooks, the agent wrapper and the skill links",
  uninstall: "List, and with --yes remove, what install put into ~/.claude, ~/.codex and ~/.agents",
  doctor: "Run YACO health checks against ~/.yaco and the current repo",
  paths: "Resolve canonical YACO paths (YACO_HOME, sessions, events, ...)",
  project: "Operate on registered YACO projects (move metadata, ...)",
  plan: "Promote the plan directory into a private, colocated git repo",
  gate: "Run the repo's exit gate (verify/doc/review/qa floor) against the session's diff",
};
type Area = keyof typeof AREA_HELP;
const AREAS = Object.keys(AREA_HELP) as Area[];

function helpText(): string {
  const rows = AREAS.map((a) => `  ${a.padEnd(10)} ${AREA_HELP[a]}`).join("\n");
  const providerList = listProviderIds().join(", ");
  return `yaco — YACO unified CLI

Usage:
  yaco <area> <command> [args...]
  yaco <area> --help
  yaco --help
  yaco --version

Areas:
${rows}

Provider shortcuts:
  yaco <provider> [args...]   Equivalent to \`yaco agent start <provider> [args...]\`
                              Providers: ${providerList}
                              (flags that yaco does not know go to the provider CLI)

Global flags:
  --json     Emit machine-readable JSON instead of text
  --help     Show this help (or area-specific help when after an area)
  --version  Print the version of yaco
`;
}

type AreaHandler = (
  argv: string[],
  opts: { json: boolean },
) => Promise<Result<unknown>> | Result<unknown>;

const HANDLERS: Record<Area, AreaHandler> = {
  agent: handleAgent,
  task: handleTask,
  worktree: handleWorktree,
  schedule: handleSchedule,
  align: handleAlign,
  init: handleInit,
  install: handleInstall,
  uninstall: handleUninstall,
  doctor: handleDoctor,
  paths: handlePaths,
  project: handleProject,
  plan: handlePlan,
  gate: handleGate,
};

function isArea(value: string): value is Area {
  return (AREAS as readonly string[]).includes(value);
}

async function dispatch(argv: string[]): Promise<{ result: Result<unknown>; json: boolean }> {
  const top = parseArgs(argv);
  const json = "json" in top.flags;

  const area = top.positional[0];
  if (area === undefined) {
    if (top.flags["version"]) {
      const version = packageVersion();
      return { result: dual(json, { version }, () => `${version}\n`), json };
    }
    return { result: ok({ help: helpText() }), json };
  }

  const run: AreaHandler | undefined = hasProvider(area)
    ? (rest, opts) => runStart([area, ...rest], opts)
    : isArea(area) ? HANDLERS[area] : undefined;
  try {
    if (!run) throw new CliError(ErrCode.USAGE, `unknown area: ${area}. Run \`yaco --help\` for the list.`);
    return { result: await run(argv.slice(argv.indexOf(area) + 1), { json }), json };
  } catch (e) {
    return { result: toErr(e), json };
  }
}

function textEnvelope(value: unknown): string | undefined {
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v["help"] === "string") return v["help"];
    if (typeof v["text"] === "string") return v["text"];
  }
  return undefined;
}

function render(result: Result<unknown>, json: boolean): void {
  if (isErr(result)) {
    if (json) {
      // Stdout stays empty: a caller can rely on it.
      const error: Record<string, unknown> = {
        code: result.code,
        message: result.message,
      };
      if (result.details !== undefined) error["details"] = result.details;
      emit({ ok: false, error }, "stderr");
    } else {
      process.stderr.write(`error [${result.code}]: ${result.message}\n`);
    }
    return;
  }
  if (json) {
    emit({ ok: true, data: result.value });
    return;
  }
  const text = textEnvelope(result.value);
  if (text !== undefined) {
    process.stdout.write(text);
    if (!text.endsWith("\n")) process.stdout.write("\n");
    return;
  }
  process.stderr.write(
    "error [INTERNAL]: command returned an unrendered result in text mode " +
      "(expected a {text} or {help} envelope)\n",
  );
}

function renderExitCode(result: Result<unknown>, json: boolean): number {
  if (isErr(result)) return exitCodeFor(result.code);
  if (!json && textEnvelope(result.value) === undefined) {
    return exitCodeFor(ErrCode.INTERNAL);
  }
  return 0;
}

/** A reader that closes the pipe ends the command without a stack trace. A closed stderr loses
 * messages only, so the command goes on and keeps its exit code. */
function endOnClosedPipe(): void {
  const onError = (closed: () => void) => (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") throw e;
    closed();
  };
  process.stdout.on("error", onError(() => process.exit()));
  process.stderr.on("error", onError(() => {}));
}

async function main(): Promise<void> {
  endOnClosedPipe();
  const argv = process.argv.slice(2);
  const { result, json } = await dispatch(argv);
  render(result, json);
  // No `process.exit()`: it can cut a large output when stdout is a pipe.
  process.exitCode = renderExitCode(result, json);
}

export { AREAS, helpText, dispatch, main, textEnvelope, renderExitCode };
