/** `yaco task <subcommand>` — area dispatcher.
 *
 *  Subcommands:
 *    set <id> --data | --stdin | --file [--repo <p>] [--json]
 *    attach <id> <session-handle> [--repo <p>] [--json]
 *    detach <id> <session-handle> [--repo <p>] [--json]
 *    rm <id> [--repo <p>] [--json]
 *    archive <id> [--repo <p>] [--json]
 *    validate [--id <id>] [--repo <p>] [--json]
 *    get <id> [--repo <p>] [--json]
 *    list [--workset active|backlog|archive|all] [--state <s>] [--grep <text>] [--repo <p>] [--json]
 *
 *  Every subcommand resolves the tasks location through resolveTaskPaths
 *  (`<repo>/.yaco/plan/tasks`).
 */

import { unknownSubcommand } from "../unknown-subcommand.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { isState, STATES, type State, type TaskWorksetFilter } from "../../lib/core/task/index.ts";
import { runArchive } from "./archive.ts";
import { runGet } from "./get.ts";
import { runLink } from "./link.ts";
import { runList } from "./list.ts";
import { runRm } from "./rm.ts";
import { runSet } from "./set.ts";
import { runValidate } from "./validate.ts";

const HELP = `yaco task — read and mutate the project task graph

Usage:
  yaco task set <id> --data '<json>' [--repo <p>] [--json]
  yaco task set <id> --stdin           [--repo <p>] [--json]
  yaco task set <id> --file <path>     [--repo <p>] [--json]
  yaco task attach <id> <session-handle>  [--repo <p>] [--json]
  yaco task detach <id> <session-handle>  [--repo <p>] [--json]
  yaco task rm <id>                    [--repo <p>] [--json]
  yaco task archive <id>               [--repo <p>] [--json]
  yaco task validate [--id <id>]       [--repo <p>] [--json]
  yaco task get <id>                   [--repo <p>] [--json]
  yaco task list                       [--workset active|backlog|archive|all] [--state <s>] [--grep <text>] [--repo <p>] [--json]

Flags:
  --data '<json>'   Inline JSON payload (mutually exclusive with --stdin/--file)
  --stdin           Read JSON payload from stdin
  --file <path>     Read JSON payload from a file
  --id <id>         Narrow \`validate\` to one task + its parent chain
  --workset <w>     Filter \`list\` by workset: active, backlog, archive, or all
  --state <s>       Filter \`list\` by state: ${STATES.join(", ")}
  --grep <text>     Filter \`list\` by a text in the title or the description, in any case
  --repo <path>     Override repo root (defaults to cwd)
  --json            Emit the {ok,data}/{ok,error} envelope
`;

interface ParsedSub {
  positional: string[];
  flags: {
    json: boolean;
    repo?: string | boolean;
    data?: string;
    stdin?: boolean;
    file?: string;
    id?: string;
    workset?: TaskWorksetFilter;
    state?: State;
    grep?: string;
    help?: boolean;
  };
}

function parseSub(argv: string[]): ParsedSub {
  const out: ParsedSub = { positional: [], flags: { json: false } };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      out.flags.help = true;
      continue;
    }
    if (arg === "--json") {
      out.flags.json = true;
      continue;
    }
    if (arg === "--stdin") {
      out.flags.stdin = true;
      continue;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 0) {
      const key = arg.slice(2, eq);
      const val = arg.slice(eq + 1);
      assignFlag(out, key, val);
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith("--") && next !== "--")) {
        // Treat as boolean flag — unknown flags fall through to USAGE later.
        assignFlag(out, key, true);
      } else {
        assignFlag(out, key, next);
        i++;
      }
      continue;
    }
    out.positional.push(arg);
  }
  return out;
}

function assignFlag(out: ParsedSub, key: string, val: string | boolean): void {
  switch (key) {
    case "json":
      out.flags.json = val === true || val === "true";
      return;
    case "data":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--data requires a value");
      }
      out.flags.data = val;
      return;
    case "file":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--file requires a value");
      }
      out.flags.file = val;
      return;
    case "id":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--id requires a value");
      }
      out.flags.id = val;
      return;
    case "repo":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--repo requires a value");
      }
      out.flags.repo = val;
      return;
    case "workset":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--workset requires a value");
      }
      if (!["active", "backlog", "archive", "all"].includes(val)) {
        throw new CliError(ErrCode.USAGE, "--workset must be one of: active, backlog, archive, all");
      }
      out.flags.workset = val as TaskWorksetFilter;
      return;
    case "state":
      if (typeof val !== "string") {
        throw new CliError(ErrCode.USAGE, "--state requires a value");
      }
      if (!isState(val)) {
        throw new CliError(ErrCode.USAGE, `--state must be one of: ${STATES.join(", ")}`);
      }
      out.flags.state = val;
      return;
    case "grep":
      if (typeof val !== "string" || !val.trim()) {
        throw new CliError(ErrCode.USAGE, "--grep requires a text");
      }
      out.flags.grep = val.trim();
      return;
    default:
      throw new CliError(ErrCode.USAGE, `unknown flag: --${key}`);
  }
}

export async function handleTask(
  argv: string[],
  opts: { json: boolean },
): Promise<Result<unknown>> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }

  const sub = argv[0]!;
  const rest = argv.slice(1);
  const parsed = parseSub(rest);
  if (parsed.flags.help) return ok({ help: HELP });
  const json = opts.json || parsed.flags.json;

  switch (sub) {
    case "set": {
      const id = parsed.positional[0];
      if (!id) throw new CliError(ErrCode.USAGE, "yaco task set <id> --data|--stdin|--file");
      if (parsed.positional.length > 1) {
        throw new CliError(
          ErrCode.USAGE,
          "yaco task set: positional JSON is not supported; use --data, --stdin, or --file",
        );
      }
      return runSet(id, {
        json,
        data: parsed.flags.data,
        stdin: parsed.flags.stdin,
        file: parsed.flags.file,
        repo: parsed.flags.repo,
      });
    }
    case "rm": {
      const id = parsed.positional[0];
      if (!id || parsed.positional.length !== 1) {
        throw new CliError(ErrCode.USAGE, "yaco task rm <id>");
      }
      return runRm(id, { json, repo: parsed.flags.repo });
    }
    case "attach":
    case "detach": {
      const id = parsed.positional[0];
      const handle = parsed.positional[1];
      if (!id || !handle || parsed.positional.length !== 2) {
        throw new CliError(ErrCode.USAGE, `yaco task ${sub} <id> <session-handle>`);
      }
      return runLink(sub, id, handle, { json, repo: parsed.flags.repo });
    }
    case "archive": {
      const id = parsed.positional[0];
      if (!id || parsed.positional.length !== 1) {
        throw new CliError(ErrCode.USAGE, "yaco task archive <id>");
      }
      return runArchive(id, { json, repo: parsed.flags.repo });
    }
    case "validate": {
      if (parsed.positional.length > 0) {
        throw new CliError(
          ErrCode.USAGE,
          "yaco task validate takes no positional args (use --id <id>)",
        );
      }
      return runValidate({ json, id: parsed.flags.id, repo: parsed.flags.repo });
    }
    case "get": {
      const id = parsed.positional[0];
      if (!id || parsed.positional.length !== 1) {
        throw new CliError(ErrCode.USAGE, "yaco task get <id>");
      }
      return runGet(id, { json, repo: parsed.flags.repo });
    }
    case "list": {
      if (parsed.positional.length > 0) {
        throw new CliError(ErrCode.USAGE, "yaco task list takes no positional args");
      }
      const { repo, workset, state, grep } = parsed.flags;
      return runList({ json, repo, workset, state, grep });
    }
    default:
      throw unknownSubcommand("task", sub, HELP);
  }
}
