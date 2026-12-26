import { execFileSync, execSync, spawnSync } from "child_process";
import { readFileSync } from "fs";
import { uptime } from "os";
import { basename } from "path";
import { cgroupEscapePrefix, cgroupLeaf, GUARD_SERVER, LIST_SESSIONS, needsCgroupEscape, paneTarget, parseSessions, SERVER_HAS_SESSION, START_SERVER, tmuxFolder, type TmuxSession } from "./tmux-escape.ts";
import { hasEnded, readState } from "./session-state.ts";
import type { SessionState } from "./model.ts";
import { readProcesses, type ProcessInfo } from "./processes.ts";
import { listProviders } from "./providers/index.ts";
import { shellEscape } from "./providers/shell-escape.ts";
import { isPidAlive } from "../task/lock.ts";
import { CliError, ErrCode } from "../errors.ts";
import { which } from "../which.ts";
import { yacoExecutable } from "../../../package-root.ts";

const EXEC_TIMEOUT_MS = 5000;
const CAPTURE_MAX_BYTES = 256 * 1024 * 1024;
const RGB_TERMINAL_FEATURES = [
  "xterm-256color:RGB",
  "tmux-256color:RGB",
  "screen-256color:RGB",
] as const;
// Lazy: the provider registry imports this module too.
let _knownAgentCommands: Set<string> | null = null;
function knownAgentCommands(): Set<string> {
  return (_knownAgentCommands ??= new Set(listProviders().map((p) => p.executable)));
}
const THEME_ENV_KEYS = ["MULTMUX_THEME", "MULTMUX_COLOR_SCHEME", "GTK_THEME", "KDE_COLOR_SCHEME"] as const;
const LINUX_THEME_COMMANDS = [
  "gsettings get org.gnome.desktop.interface color-scheme",
  "gsettings get org.gnome.desktop.interface gtk-theme",
  "kreadconfig6 --group General --key ColorScheme",
  "kreadconfig5 --group General --key ColorScheme",
] as const;

const agentTarget = (handle: string) => paneTarget(handle, readState(handle)?.pane);
function keyTarget(handle: string): string {
  const state = readState(handle);
  if (!state || hasEnded(state)) throw new CliError(ErrCode.NOT_FOUND, `the agent of "${handle}" ended`);
  return paneTarget(handle, state.pane);
}
const quotedTarget = (handle: string) => `"${agentTarget(handle)}"`;

function exec(cmd: string): string {
  return execSync(cmd, {
    encoding: "utf-8",
    maxBuffer: CAPTURE_MAX_BYTES,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: EXEC_TIMEOUT_MS,
  }).trim();
}

function execTmux(args: string[], input?: string): string {
  return execFileSync("tmux", args, {
    input,
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: EXEC_TIMEOUT_MS,
  });
}

export function isTmuxAvailable(): boolean {
  return which("tmux") !== null;
}

function isTmuxServerRunning(): boolean {
  try {
    execSync("tmux list-sessions", { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

let _cgroupEscapeNeeded: boolean | undefined = undefined;
export function cgroupEscapeNeeded(): boolean {
  if (_cgroupEscapeNeeded !== undefined) return _cgroupEscapeNeeded;
  if (process.platform !== "linux" || which("systemd-run") === null) {
    return (_cgroupEscapeNeeded = false);
  }
  try {
    return (_cgroupEscapeNeeded = needsCgroupEscape(
      cgroupLeaf(readFileSync("/proc/self/cgroup", "utf-8")),
    ));
  } catch {
    return (_cgroupEscapeNeeded = false);
  }
}

/** Only the client that starts the tmux server needs the escape: the server forks each later
 * session into its own cgroup. */
const startServerCommand = (): string =>
  `${cgroupEscapeNeeded() ? cgroupEscapePrefix() : ""}tmux ${START_SERVER.map(shellEscape).join(" ")}`;

export function hasSession(handle: string): boolean {
  return checkSessionAlive(handle) === true;
}

/** Somebody has it open in a terminal. */
export const isAttached = (handle: string): boolean =>
  execTmux(["display-message", "-p", "-t", agentTarget(handle), "#{session_attached}"]).trim() !== "0";

/** tmux ran and found nothing. A timeout or a tmux that cannot start has another status. */
const isRefusal = (e: unknown): boolean => (e as { status?: unknown }).status === 1;

/** null = uncertain (a timeout, an error of tmux). Only `false` permits a delete. */
export function checkSessionAlive(handle: string): boolean | null {
  try {
    execTmux(["has-session", "-t", agentTarget(handle)]);
    return true;
  } catch (e) {
    return isRefusal(e) ? false : null;
  }
}

/** `has-session` sees one tmux socket only, so a caller on another socket sees each live session
 * as dead. The process table is global: a live PID forbids the delete of a state file. */
export function isProcessAlive(pid: number | undefined | null): boolean {
  return Boolean(pid && pid > 0 && isPidAlive(pid));
}

/** The clock can be corrected some time after the boot. */
const BOOT_MARGIN_MS = 60_000;
export const isBeforeBoot = (time = "", marginMs = BOOT_MARGIN_MS): boolean => Date.parse(time) < Date.now() - uptime() * 1000 - marginMs;

/** tmux sees one socket only: with a wrong `$TMUX` each live session looks dead, so the process
 * must be gone too. In a tmux session that yaco did not start, only the process counts. */
export function confirmedDead(tmuxAlive: boolean | null, state: Pick<SessionState, "pid" | "pane"> & { createdAt?: string } | null): boolean {
  if (state && hasEnded(state)) return true;
  if (tmuxAlive !== false) return false; // alive or uncertain: never delete
  return isBeforeBoot(state?.createdAt) || !isProcessAlive(state?.pid);
}

/** A session gets its time before the tmux server that it founds. */
const FOUNDING_MS = 10_000;

/** For a session that is gone. True: its tmux server is gone too. False: that server lives, so
 * somebody ended the session. Null: tmux does not tell. */
export function endedWithServer({ createdAt }: Pick<SessionState, "createdAt">): boolean | null {
  try {
    const startedAt = Number(execTmux(["display-message", "-p", "#{start_time}"])) * 1000;
    return Date.parse(createdAt) + FOUNDING_MS < startedAt;
  } catch (e) {
    return isRefusal(e) ? true : null;
  }
}

const AGENT_START_MAX_MS = 60_000;

/** As `isProcessAlive`, but without a zombie, and without a later process that has the same PID. */
export function isAgentRunning({ pid, provider, createdAt }: Pick<SessionState, "pid" | "provider" | "createdAt">): boolean {
  if (!isProcessAlive(pid)) return false;
  const { stdout } = spawnSync("ps", ["-o", "stat=,lstart=,comm=", "-p", String(pid)], {
    encoding: "utf-8", timeout: EXEC_TIMEOUT_MS, env: { ...process.env, LC_ALL: "C" },
  });
  const [, stat, startedAt, command] = /^\s*(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.+?)\s*$/.exec(stdout ?? "") ?? [];
  if (!stat || stat.startsWith("Z")) return false;
  const executable = listProviders().find(({ id }) => id === provider)?.executable;
  return basename(command!) === executable && Date.parse(startedAt!) <= Date.parse(createdAt) + AGENT_START_MAX_MS;
}

export function ensureTrueColorSupport(): void {
  const existing = exec(`tmux show-options -gv terminal-features 2>/dev/null || true`);
  const configured = new Set(existing.split("\n").map((line) => line.trim()).filter(Boolean));
  for (const feature of RGB_TERMINAL_FEATURES) {
    if (configured.has(feature)) continue;
    execTmux(["set-option", "-ag", "terminal-features", feature]);
  }
}

export function newSessionCommand(
  handle: string,
  command: string,
  projectPath: string,
): string {
  // Always given: while tmux loads its configuration, a session without it gets the folder of the
  // client that started the server.
  const cwdArg = `-c ${shellEscape(tmuxFolder(projectPath))}`;
  // A tmux server that runs already does not take the environment of the caller.
  const yacoHome = process.env["YACO_HOME"];
  const envArg = yacoHome && yacoHome.length > 0 ? `-e ${shellEscape(`YACO_HOME=${yacoHome}`)} ` : "";
  // With `-e`: tmux would run a leading `VAR=val` as the program, and the pane would die.
  const yacoBin = yacoExecutable();
  const yacoBinArg = yacoBin.length > 0 ? `-e ${shellEscape(`YACO_BIN=${yacoBin}`)} ` : "";
  return `tmux new-session -d -s "${handle}" ${cwdArg} ${envArg}${yacoBinArg}-x 333 -y 100 ${command}`;
}

export function createSession(handle: string, command: string, cwd?: string): void {
  const projectPath = cwd ?? process.cwd();
  const options = { stdio: "pipe", cwd: projectPath, timeout: EXEC_TIMEOUT_MS } as const;
  try {
    if (!isTmuxServerRunning()) execSync(startServerCommand(), options);
    execSync(newSessionCommand(handle, command, projectPath), options);
  } catch (error) {
    // Not error.message: it has the whole command, and with it the prompt.
    const { code, stderr } = error as { code?: string; stderr?: Buffer };
    const reason = String(stderr ?? "").trim() || code || "no reason given";
    if (!which("tmux")) throw new CliError(ErrCode.ENV, "tmux not found on $PATH — install tmux");
    if (reason !== "command too long" && code !== "E2BIG") {
      throw new CliError(ErrCode.INTERNAL, `tmux could not create the session: ${reason}`);
    }
    throw new CliError(ErrCode.INVALID, "tmux takes a command of at most 16 KB: write the prompt to a file, and tell the agent to read it");
  }
  try {
    ensureTrueColorSupport();
    setSessionOptions(handle);
  } catch (error) {
    // A provider that ends at once takes the session with it, and `start` then tells why.
    if (checkSessionAlive(handle) !== false) {
      console.error(`Warning: tmux did not take the options of session "${handle}": ${(error as Error).message}`);
    }
  }
}

const SESSION_OPTIONS = [
  ["status", "off"], ["window-size", "latest"], ["mouse", "on"], ["allow-passthrough", "on"],
] as const;

/** Before 3.8 the server crashes when a client that gets the focus has just lost its session. */
const FOCUS_EVENTS = ["if-shell", "-F", "#{m|r:^(next-)?(3[.]([89]|[1-9][0-9])|[4-9]|[1-9][0-9]),#{version}}", "set-option -s focus-events on"];

function setSessionOptions(handle: string): void {
  const target = agentTarget(handle);
  execTmux([...SERVER_HAS_SESSION, ";", ...SESSION_OPTIONS.flatMap(([name, value]) => ["set-option", "-t", target, name, value, ";"]), ...FOCUS_EVENTS, ";", "source-file", "-"], GUARD_SERVER);
}

function oscHex(code: string, rgb: string): string {
  const payload = `${code};rgb:${rgb}`;
  const bytes: string[] = ["1b", "5d"];
  for (const ch of payload) bytes.push(ch.charCodeAt(0).toString(16).padStart(2, "0"));
  bytes.push("1b", "5c");
  return bytes.join(" ");
}

type ThemeCommandRunner = (cmd: string) => string | null;

function parseThemeHint(value: string | undefined): boolean | null {
  const normalized = value?.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("dark")) return true;
  if (normalized.includes("light")) return false;
  return null;
}

function parseColorFgBg(value: string | undefined): boolean | null {
  const parts = value?.split(";").filter(Boolean);
  if (!parts?.length) return null;
  const background = Number(parts[parts.length - 1]);
  if (!Number.isInteger(background)) return null;
  if (background === 0 || background === 8) return true;
  if (background === 7 || background === 15) return false;
  return null;
}

function runThemeCommand(cmd: string): string | null {
  try {
    return execSync(cmd, { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 1000 }).trim();
  } catch {
    return null;
  }
}

export function detectDarkMode(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  runCommand: ThemeCommandRunner = runThemeCommand,
): boolean {
  for (const key of THEME_ENV_KEYS) {
    const detected = parseThemeHint(env[key]);
    if (detected !== null) return detected;
  }

  const colorFgBg = parseColorFgBg(env.COLORFGBG);
  if (colorFgBg !== null) return colorFgBg;

  if (platform === "darwin") {
    const style = runCommand("defaults read -g AppleInterfaceStyle");
    const detected = parseThemeHint(style ?? undefined);
    return detected ?? style !== null;
  }

  if (platform === "linux") {
    for (const cmd of LINUX_THEME_COMMANDS) {
      const detected = parseThemeHint(runCommand(cmd) ?? undefined);
      if (detected !== null) return detected;
    }
  }

  return false;
}

function oscColorResponseHex(): string {
  const dark = detectDarkMode();
  const fg = dark ? "8383/9494/9696" : "6565/7b7b/8383";
  const bg = dark ? "0000/2b2b/3636" : "fdfd/f6f6/e3e3";
  return `${oscHex("10", fg)} ${oscHex("11", bg)}`;
}

/** Codex asks for the colors at its start. A reply without a query shows as text in its input. */
export function startOscColorQueryResponder(handle: string): void {
  const target = agentTarget(handle);
  const hex = oscColorResponseHex();
  const script = [
    `target=${shellEscape(target)}`,
    `hex=${shellEscape(hex)}`,
    "query10=$'\\033]10;?\\033\\\\'",
    "query11=$'\\033]11;?\\033\\\\'",
    "buf=''",
    "deadline=$((SECONDS + 6))",
    "while (( SECONDS < deadline )); do",
    "  if IFS= read -r -t 0.2 -n 1 ch; then",
    '    buf="${buf}${ch}"',
    '    if (( ${#buf} > 64 )); then buf="${buf: -64}"; fi',
    '    if [[ "$buf" == *"$query10"* || "$buf" == *"$query11"* ]]; then',
    '      tmux send-keys -t "$target" -H $hex >/dev/null 2>&1 || true',
    "      buf=''",
    "    fi",
    "  fi",
    "done",
  ].join("\n");
  try {
    execTmux(["pipe-pane", "-o", "-t", target, `bash -lc ${shellEscape(script)}`]);
  } catch { /* best-effort */ }
}

export function getPanePid(handle: string): number | null {
  const target = agentTarget(handle);
  return readPanes(target)?.get(target)?.pid ?? null;
}

export function resolveAgentPidFromProcesses(
  processes: readonly ProcessInfo[],
  rootPid: number,
  preferredCommand?: string,
): number | null {
  const children = new Map<number, ProcessInfo[]>();
  for (const process of processes) {
    const bucket = children.get(process.ppid);
    if (bucket) {
      bucket.push(process);
    } else {
      children.set(process.ppid, [process]);
    }
  }

  const queue = [...(children.get(rootPid) ?? [])];
  const descendants: ProcessInfo[] = [];

  while (queue.length > 0) {
    const process = queue.shift()!;
    descendants.push(process);
    queue.push(...(children.get(process.pid) ?? []));
  }

  if (descendants.length === 0) return null;

  if (preferredCommand) {
    const preferred = descendants.find((process) => process.command === preferredCommand);
    return preferred?.pid ?? null;
  }

  const knownAgent = descendants.find((process) => knownAgentCommands().has(process.command));
  if (knownAgent) return knownAgent.pid;

  return descendants[0]!.pid;
}

export function getAgentPid(handle: string, preferredCommand?: string): number | null {
  const panePid = getPanePid(handle);
  if (panePid === null) return null;

  return agentPidUnderPane(readProcesses(), panePid, preferredCommand);
}

function agentPidUnderPane(
  processes: readonly ProcessInfo[],
  panePid: number,
  preferredCommand?: string,
): number | null {
  const agentPid = resolveAgentPidFromProcesses(processes, panePid, preferredCommand);
  return agentPid ?? (preferredCommand ? null : panePid);
}

export interface TmuxProbe {
  alive(handle: string): boolean | null;
  agentPid(handle: string, preferredCommand?: string): number | null;
  mayAsk(handle: string): boolean;
}

interface Pane {
  pid: number;
  lastOutput: number;
  title: string;
}

function readPanes(window?: string): Map<string, Pane> | null {
  try {
    const target = window === undefined ? ["-a"] : ["-t", window];
    const format = "#{session_name}:#{pane_id}:#{pane_pid}:#{window_activity}:#{pane_title}";
    const panes = new Map<string, Pane>();
    for (const line of execTmux(["list-panes", ...target, "-F", format]).split("\n")) {
      const [, name, id, pid, lastOutput, title] = /^([^:]+):(%\d+):(\d+):(\d*):(.*)$/s.exec(line) ?? [];
      if (!name) continue;
      const pane = { pid: Number(pid), lastOutput: Number(lastOutput), title: title! };
      panes.set(paneTarget(name, id), pane);
      if (!panes.has(paneTarget(name))) panes.set(paneTarget(name), pane);
    }
    return panes;
  } catch (e) {
    return isRefusal(e) ? new Map() : null;
  }
}

const STILL_S = 5;
/** Codex blinks its title while a dialog waits. */
const ASKING_TITLE = /^\[ [.!] \] Action Required/;

const paneMayAsk = (pane: Pane | undefined): boolean =>
  pane !== undefined && (Date.now() / 1000 - pane.lastOutput >= STILL_S || ASKING_TITLE.test(pane.title));

export function listTmuxSessions(): TmuxSession[] {
  try {
    return parseSessions(execTmux(LIST_SESSIONS));
  } catch {
    return [];
  }
}

export function snapshotTmuxProbe(): TmuxProbe {
  const panes = readPanes();
  let processes: ProcessInfo[] | undefined;
  return {
    alive: (handle) => (panes ? panes.has(agentTarget(handle)) : null),
    agentPid: (handle, preferredCommand) => {
      const panePid = panes?.get(agentTarget(handle))?.pid;
      if (panePid === undefined) return null;
      processes ??= readProcesses();
      return agentPidUnderPane(processes, panePid, preferredCommand);
    },
    mayAsk: (handle) => paneMayAsk(panes?.get(agentTarget(handle))),
  };
}

const PASTE_CHUNK_CHARS = 500;

/** Claude folds one paste of ~800 characters or 3 line ends into a `[Pasted text]` block, and a
 * slash command in it does not run. */
export function pasteChunks(text: string): string[] {
  const chunks: string[] = [];
  const lines = text.match(/[^\n]*\n|[^\n]+/g) ?? [];
  // An odd line is the first one: a TUI makes an image of a path that is a paste of its own.
  for (let at = 0, next = 2 - (lines.length % 2); at < lines.length; at = next, next += 2) {
    const chars = Array.from(lines.slice(at, next).join(""));
    for (let i = 0; i < chars.length; i += PASTE_CHUNK_CHARS) chunks.push(chars.slice(i, i + PASTE_CHUNK_CHARS).join(""));
  }
  return chunks;
}

/** `beforeKey` gets the screen as it is just before the paste. The paste of one chunk, the load of
 * the next and its look are one start of tmux. */
export function pasteText(handle: string, chunks: readonly string[], beforeKey: (pasted: number, screen: string) => void): void {
  const bufferName = `multmux-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let paste: string[] = [];
  try {
    for (const [i, chunk] of chunks.entries()) {
      const screen = execTmux([...paste, "load-buffer", "-b", bufferName, "-", ";", ...captureArgs(handle)], chunk);
      beforeKey(i, screen);
      // Without bracketed paste (-p), the autocomplete of Codex takes part of a slash command.
      paste = ["paste-buffer", "-d", "-p", "-t", keyTarget(handle), "-b", bufferName, ";"];
    }
    if (paste.length > 0) execTmux(paste);
  } catch (error) {
    try {
      execTmux(["delete-buffer", "-b", bufferName]);
    } catch { /* best-effort cleanup */ }
    throw error;
  }
}

/** `beforeKey` runs before each paste and before the Enter, with the text that is pasted so far. It
 * can throw to stop there: a dialog that opened meanwhile would take the keys. */
export function sendKeys(
  handle: string,
  text: string,
  beforeKey: (typed: string, images: number, screen: string) => void = () => {},
  images: readonly string[] = [],
): void {
  const chunks = pasteChunks(text);
  pasteText(handle, [...chunks, ...images], (count, screen) => beforeKey(chunks.slice(0, count).join(""), Math.max(count - chunks.length, 0), screen));
  beforeKey(text, images.length, captureScreen(handle));
  execTmux(["send-keys", "-t", keyTarget(handle), "Enter"]);
}

const VALID_RAW_KEYS = /^[a-zA-Z0-9_-]+$/;

export function sendRawKeys(handle: string, ...keys: string[]): void {
  if (!keys.every((key) => VALID_RAW_KEYS.test(key))) {
    throw new Error(`Invalid key name: "${keys.join(" ")}"`);
  }
  execTmux(["send-keys", "-t", keyTarget(handle), ...keys]);
}

export function renameSession(oldHandle: string, newHandle: string): void {
  execSync(`tmux rename-session -t ${quotedTarget(oldHandle)} "${newHandle}"`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
}

export function killSession(handle: string, pane?: string): void {
  execTmux([pane ? "kill-pane" : "kill-session", "-t", paneTarget(handle, pane)]);
}

export function capturePane(
  handle: string,
  lines?: number,
  includeEscapes = false,
): string {
  // Always with the whole screen, whose last rows can be blank.
  const escapeFlag = includeEscapes ? " -e" : "";
  const raw = exec(`tmux capture-pane -t ${quotedTarget(handle)} -p${escapeFlag} -S -${lines ?? ""}`);
  if (lines === undefined) return raw;
  const allLines = raw.split("\n");
  return allLines.slice(-lines).join("\n");
}

const captureArgs = (handle: string): string[] => ["capture-pane", "-p", "-e", "-t", agentTarget(handle)];

export function captureScreen(handle: string): string {
  return execTmux(captureArgs(handle));
}
