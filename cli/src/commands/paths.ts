import { join } from "node:path";

import { parseArgs } from "../lib/core/args.ts";
import { CliError, ErrCode } from "../lib/core/errors.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { dual } from "../lib/core/render.ts";
import { resolveRepoRoot } from "./task/paths.ts";
import {
  agentWrapperPath,
  channelsDir,
  getYacoHome,
  PLAN_DIR,
  projectsFile,
  resolveDocsDir,
  sessionsDir,
  shellSessionsDir,
  TASKS_DIR,
  uiStateDir,
  WORKTREES_DIR,
} from "../lib/core/paths/index.ts";

const HELP = `yaco paths — resolve canonical YACO paths

Usage:
  yaco paths runtime [--json]
  yaco paths project [--json] [--repo <path>]

Subcommands:
  runtime  YACO_HOME and the runtime directories rooted under it
  project  Absolute plan, tasks, worktrees and doc paths for a repo

Flags for 'project':
  --repo <path>   Override the repo root (defaults to cwd; in the plan folder, to its project)
`;

export type RuntimePaths = {
  yacoHome: string;
  projectsFile: string;
  sessionsDir: string;
  uiStateDir: string;
  shellSessionsDir: string;
  channelsDir: string;
  agentWrapperPath: string;
};

function runtimePaths(): RuntimePaths {
  return {
    yacoHome: getYacoHome(),
    projectsFile: projectsFile(),
    sessionsDir: sessionsDir(),
    uiStateDir: uiStateDir(),
    shellSessionsDir: shellSessionsDir(),
    channelsDir: channelsDir(),
    agentWrapperPath: agentWrapperPath(),
  };
}

export async function handlePaths(
  argv: string[],
  opts: { json: boolean },
): Promise<Result<unknown>> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }

  const sub = argv[0];
  const rest = argv.slice(1);

  switch (sub) {
    case "runtime": {
      if (rest.some((t) => t === "--help" || t === "-h")) {
        return ok({ help: HELP });
      }
      const data = runtimePaths();
      return dual(opts.json, data, () => renderPaths(data));
    }

    case "project": {
      if (rest.some((t) => t === "--help" || t === "-h")) {
        return ok({ help: HELP });
      }
      const parsed = parseArgs(rest);
      const unknown = Object.keys(parsed.flags).find((flag) => flag !== "json" && flag !== "repo");
      if (unknown !== undefined || parsed.positional.length > 0) {
        const what = unknown === undefined ? `argument: ${parsed.positional[0]}` : `flag: ${unknown}`;
        throw new CliError(ErrCode.USAGE, `unknown ${what}. For another folder: yaco paths project --repo <path>`);
      }
      const repo = resolveRepoRoot(parsed.flags["repo"]);
      const data = {
        plan: join(repo, PLAN_DIR),
        tasks: join(repo, TASKS_DIR),
        worktrees: join(repo, WORKTREES_DIR),
        docs: resolveDocsDir(repo),
      };
      return dual(opts.json, data, () => renderPaths(data));
    }

    default:
      throw new CliError(
        ErrCode.USAGE,
        `unknown subcommand: paths ${sub}. Run \`yaco paths --help\`.`,
      );
  }
}

function renderPaths(paths: Record<string, string>): string {
  const keys = Object.keys(paths);
  const width = Math.max(...keys.map((k) => k.length));
  return keys.map((k) => `${k.padEnd(width)}  ${paths[k]}`).join("\n") + "\n";
}
