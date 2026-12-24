/** -> See: `doc/main/cli/align.md` */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { replaceFile } from "../../lib/core/replace-file.ts";
import {
  formatStatus,
  parseStatus,
  type Role,
  type Status,
} from "./protocol.ts";

export interface OpenTurn {
  turnSeq: number;
  role: Role;
  baseHash: string;
}

export type WaitStatus = "YOUR_TURN" | "DONE" | "TIMEOUT" | "ERROR";

export interface WaitOutcome {
  status: WaitStatus;
  parsed?: Status;
  message?: string;
}

export interface WaitOptions {
  bundle: string;
  role: Role;
  intervalMs: number;
  /** 0 means no limit. */
  timeoutMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const discussionDir = (bundle: string) => join(bundle, "discussion");
export const finalDir = (bundle: string) => join(bundle, "final");
export const statusPath = (bundle: string) => join(discussionDir(bundle), "status.txt");
const alignDir = (bundle: string) => join(discussionDir(bundle), ".align");
const turnPath = (bundle: string) => join(alignDir(bundle), "turn.json");

export function turnFilePath(bundle: string, turnSeq: number, role: Role): string {
  return join(discussionDir(bundle), `${pad(turnSeq)}_${role}.md`);
}

export function turnFileFilled(bundle: string, turnSeq: number, role: Role): boolean {
  const path = turnFilePath(bundle, turnSeq, role);
  return existsSync(path) && readFileSync(path, "utf-8").trim() !== "";
}

const pad = (n: number) => String(n).padStart(4, "0");

/** The current folder without an argument. A path to a file is an error. */
export function initTarget(dirArg: string | undefined): string {
  return rejectFilePath(resolve(dirArg ?? process.cwd()));
}

/** Without an argument, the nearest bundle from the current folder up. */
export function resolveBundle(dirArg: string | undefined): string {
  if (dirArg !== undefined) {
    const dir = rejectFilePath(resolve(dirArg));
    if (!existsSync(statusPath(dir))) {
      throw new CliError(
        ErrCode.NOT_FOUND,
        `not an alignment bundle (no discussion/status.txt under ${dir}); run 'yaco align init' first`,
      );
    }
    return dir;
  }
  const nearest = nearestBundle();
  if (nearest) return nearest;
  throw new CliError(
    ErrCode.NOT_FOUND,
    "not inside an alignment bundle (no discussion/status.txt found walking up from cwd)",
  );
}

function nearestBundle(): string | null {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(statusPath(dir))) return dir;
    if (dir === dirname(dir)) return null;
  }
}

function rejectFilePath(path: string): string {
  if (basename(path) === "status.txt" || (existsSync(path) && statSync(path).isFile())) {
    throw new CliError(
      ErrCode.USAGE,
      `pass the bundle directory, not a file path (got ${path})`,
    );
  }
  return path;
}

/** The bundle can be absent: the wait loop then gives its own ERROR (exit 2), and not NOT_FOUND
 * of the dispatcher. */
export function resolveWaitBundle(dirArg: string | undefined): string {
  return dirArg !== undefined ? rejectFilePath(resolve(dirArg)) : nearestBundle() ?? process.cwd();
}

export function readStatus(bundle: string): Status {
  const path = statusPath(bundle);
  if (!existsSync(path)) {
    throw new CliError(ErrCode.NOT_FOUND, `no alignment status at ${path}`);
  }
  const line = readFileSync(path, "utf-8").split(/\r?\n/, 1)[0] ?? "";
  const parsed = parseStatus(line);
  if (!parsed) {
    throw new CliError(ErrCode.INVALID, `malformed alignment status line: ${line}`);
  }
  return parsed;
}

export function writeStatus(bundle: string, status: Status): void {
  const path = statusPath(bundle);
  mkdirSync(dirname(path), { recursive: true });
  replaceFile(path, formatStatus(status) + "\n");
}

export function initBundle(dir: string, first: Role): Status {
  if (existsSync(statusPath(dir))) {
    throw new CliError(
      ErrCode.CONFLICT,
      `alignment already initialized at ${statusPath(dir)}`,
    );
  }
  mkdirSync(discussionDir(dir), { recursive: true });
  mkdirSync(finalDir(dir), { recursive: true });
  const status: Status = { seq: 0, next: first, codex: "PENDING", claude: "PENDING" };
  writeStatus(dir, status);
  return status;
}

/** Only paths and bytes: a new mtime or mode is no edit. */
export function hashFinal(bundle: string): string {
  const root = finalDir(bundle);
  const files: string[] = [];
  walk(root, root, files);
  files.sort();
  const top = createHash("sha256");
  for (const rel of files) {
    const fileHash = createHash("sha256").update(readFileSync(join(root, rel))).digest("hex");
    top.update(rel).update("\0").update(fileHash).update("\n");
  }
  return top.digest("hex");
}

function walk(root: string, dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walk(root, abs, out);
    else if (entry.isFile()) out.push(abs.slice(root.length + 1));
    else if (entry.isSymbolicLink()) {
      // A link to a file counts too. A link to a folder does not, because it can make a loop.
      try {
        if (statSync(abs).isFile()) out.push(abs.slice(root.length + 1));
      } catch {
        // broken symlink — ignore
      }
    }
  }
}

/** A turn that is open already keeps its first hash, so `wait` can run again before a handoff. */
export function openTurn(bundle: string, role: Role, turnSeq: number): OpenTurn {
  const existing = readOpenTurn(bundle);
  if (existing && existing.turnSeq === turnSeq && existing.role === role) {
    return existing;
  }
  const turn: OpenTurn = { turnSeq, role, baseHash: hashFinal(bundle) };
  mkdirSync(alignDir(bundle), { recursive: true });
  replaceFile(turnPath(bundle), JSON.stringify(turn));
  return turn;
}

export function readOpenTurn(bundle: string): OpenTurn | null {
  const path = turnPath(bundle);
  if (!existsSync(path)) return null;
  try {
    const t = JSON.parse(readFileSync(path, "utf-8")) as OpenTurn;
    if (
      typeof t.turnSeq === "number" &&
      (t.role === "CODEX" || t.role === "CLAUDE") &&
      typeof t.baseHash === "string"
    ) {
      return t;
    }
  } catch {
    // fall through — a corrupt snapshot is treated as no open turn
  }
  return null;
}

export function clearOpenTurn(bundle: string): void {
  rmSync(turnPath(bundle), { force: true });
}

/** A missing or malformed status is an ERROR at once: only the CLI writes it, so it is not a
 * write that is half done. */
export async function waitForTurn(opts: WaitOptions): Promise<WaitOutcome> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const start = now();
  const log = makeLogger(opts.bundle);
  log(`wait start: role=${opts.role} interval=${opts.intervalMs}ms timeout=${opts.timeoutMs}ms`);

  let prev = "";
  while (true) {
    if (opts.timeoutMs > 0 && now() - start >= opts.timeoutMs) {
      log(`wait timeout after ${now() - start}ms`);
      return { status: "TIMEOUT", message: `no turn for ${opts.role} within ${opts.timeoutMs}ms` };
    }

    const parsed = readStatusOrNull(opts.bundle);
    if (!parsed) {
      log(`ERROR: cannot read/parse status at ${statusPath(opts.bundle)}`);
      return { status: "ERROR", message: `cannot read alignment status at ${statusPath(opts.bundle)}` };
    }

    const line = formatStatus(parsed);
    if (line !== prev) {
      log(line);
      prev = line;
    }
    if (parsed.next === "DONE") return { status: "DONE", parsed };
    if (parsed.next === opts.role) return { status: "YOUR_TURN", parsed };

    await sleep(opts.intervalMs);
  }
}

function readStatusOrNull(bundle: string): Status | null {
  try {
    return readStatus(bundle);
  } catch {
    return null;
  }
}

function makeLogger(bundle: string): (msg: string) => void {
  const logPath = join(discussionDir(bundle), "wait.log");
  return (msg: string) => {
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`, "utf-8");
    } catch {
      // best-effort; never block the wait loop on a log write
    }
  };
}
