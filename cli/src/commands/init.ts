/** -> See: `doc/main/cli/init.md` */

import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../lib/core/errors.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { dual } from "../lib/core/render.ts";

const HELP = `yaco init — initialize a YACO project

Usage:
  yaco init links [--cwd <path>] [--json]
  yaco init --help

Subcommands:
  links   Create multi-tool compatibility symlinks in the project root
          (.agents/, .codex/, AGENTS.md, GEMINI.md). Requires CLAUDE.md
          to already exist. Refuses to overwrite a non-symlink at any
          target path; replaces existing symlinks idempotently.

Flags:
  --cwd <path>   Operate in <path> instead of the current directory
`;

interface LinkPlan {
  name: string;
  target: string;
}

const LINKS: ReadonlyArray<LinkPlan> = [
  { name: ".agents", target: ".claude" },
  { name: ".codex", target: ".claude" },
  { name: "AGENTS.md", target: "CLAUDE.md" },
  { name: "GEMINI.md", target: "CLAUDE.md" },
];

export interface LinkAction {
  path: string;
  target: string;
  action: "created" | "replaced";
  /** Only of a link that led to another place. */
  previousTarget?: string;
}

export interface InitLinksResult {
  cwd: string;
  links: LinkAction[];
}

type PathKind = "missing" | "symlink" | "other";

function inspectPath(path: string): PathKind {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? "symlink" : "other";
  } catch {
    return "missing";
  }
}

/** Each link of the chain that begins at `path`. */
function linksOf(path: string, seen: string[] = []): string[] {
  if (seen.includes(path) || inspectPath(path) !== "symlink") return seen;
  return linksOf(resolve(dirname(path), readlinkSync(path)), [...seen, path]);
}

export function runInitLinks(cwd: string): InitLinksResult {
  const root = resolve(cwd);

  if (inspectPath(join(root, "CLAUDE.md")) === "missing") {
    throw new CliError(
      ErrCode.ENV,
      `no CLAUDE.md found in ${root} — create it before running 'yaco init links'`,
    );
  }

  const inChain = LINKS.find(({ name }) => linksOf(join(root, "CLAUDE.md")).includes(join(root, name)));
  if (inChain) {
    throw new CliError(ErrCode.CONFLICT, `CLAUDE.md is a link to ${inChain.name}, which this command makes a link to CLAUDE.md — put the text into CLAUDE.md first`);
  }

  const taken = LINKS.map(({ name }) => join(root, name)).find((path) => inspectPath(path) === "other");
  if (taken) throw new CliError(ErrCode.IO, `will not overwrite non-symlink at ${taken}`);

  try {
    mkdirSync(join(root, ".claude"), { recursive: true });
  } catch (e) {
    throw new CliError(
      ErrCode.IO,
      `failed to create ${join(root, ".claude")}: ${(e as Error).message}`,
    );
  }

  const actions: LinkAction[] = [];
  for (const { name, target } of LINKS) {
    const path = join(root, name);
    const kind = inspectPath(path);
    let action: LinkAction["action"] = "created";
    const previousTarget = kind === "symlink" ? readlinkSync(path) : target;
    if (kind === "symlink") {
      try {
        unlinkSync(path);
      } catch (e) {
        throw new CliError(
          ErrCode.IO,
          `failed to remove existing symlink at ${path}: ${(e as Error).message}`,
        );
      }
      action = "replaced";
    }
    try {
      symlinkSync(target, path);
    } catch (e) {
      throw new CliError(
        ErrCode.IO,
        `failed to symlink ${path} -> ${target}: ${(e as Error).message}`,
      );
    }
    actions.push({ path, target, action, ...(previousTarget !== target && { previousTarget }) });
  }
  return { cwd: root, links: actions };
}

export async function handleInit(
  argv: string[],
  opts: { json: boolean },
): Promise<Result<unknown>> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }
  const sub = argv[0];
  const rest = argv.slice(1);

  if (sub === "links") {
    return handleInitLinks(rest, opts.json);
  }

  throw new CliError(
    ErrCode.USAGE,
    `unknown subcommand: init ${sub}. Run \`yaco init --help\`.`,
  );
}

function handleInitLinks(argv: string[], json: boolean): Result<unknown> {
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return ok({ help: HELP });
    if (a === "--json") { json = true; continue; }
    if (a === "--cwd" || a.startsWith("--cwd=")) {
      const v = a.startsWith("--cwd=")
        ? a.slice("--cwd=".length)
        : argv[++i];
      if (v === undefined || v === "") {
        throw new CliError(ErrCode.USAGE, "--cwd requires a value");
      }
      cwd = v;
      continue;
    }
    if (a.startsWith("-")) {
      throw new CliError(
        ErrCode.USAGE,
        `unknown flag for 'init links': ${a}`,
      );
    }
    throw new CliError(
      ErrCode.USAGE,
      `yaco init links: unexpected argument '${a}'`,
    );
  }
  const result = runInitLinks(cwd);
  return dual(json, result, () => [
    `linked ${result.links.length} paths in ${result.cwd}`,
    ...result.links.flatMap(({ path, target, previousTarget }) =>
      previousTarget === undefined ? [] : `  ${path} -> ${target} (it was a link to ${previousTarget})`),
  ].join("\n") + "\n");
}
