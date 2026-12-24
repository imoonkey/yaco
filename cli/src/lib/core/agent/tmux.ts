import { execFileSync, execSync } from "child_process";
import { readFileSync } from "fs";
import { cgroupEscapePrefix, cgroupLeaf, LIST_SESSIONS, needsCgroupEscape, paneTarget, parseSessions, tmuxFolder, type TmuxSession } from "./tmux-escape.ts";
import { hasEnded, readState } from "./session-state.ts";
import { listProviders } from "./providers/index.ts";
import { shellEscape } from "./providers/shell-escape.ts";
import { isPidAlive } from "../task/lock.ts";
import { CliError, ErrCode } from "../errors.ts";
import { which } from "../which.ts";
import { yacoExecutable } from "../../../package-root.ts";

const EXEC_TIMEOUT_MS = 5000;
/** A long scrollback with its escape sequences is some megabytes. */
const CAPTURE_MAX_BYTES = 256 * 1024 * 1024;
const RGB_TERMINAL_FEATURES = [
  "xterm-256color:RGB",
  "tmux-256color:RGB",
  "screen-256color:RGB",
] as const;
// Provider executables YACO knows how to launch, sourced from the registry so a
// new adapter needs no edit here. Resolved lazily to keep this low-level module
// free of a load-time registry dependency.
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

/** The exact pane of the agent. */
const agentTarget = (handle: string) => paneTarget(handle, readState(handle)?.pane);
/** The target of keys. Without its agent, the pane of an adopted session is a shell of the user. */
function keyTarget(handle: string): string {
  const state = readState(handle);
  if (!state || hasEnded(state)) throw new CliError(ErrCode.NOT_FOUND, `the agent of "${handle}" ended`);
  return paneTarget(handle, state.pane);
}
const quotedTarget = (handle: string) => `"${agentTarget(handle)}"`;

export interface ProcessInfo {
  pid: number;
  ppid: number;
  command: string;
}

function exec(cmd: string): string {
  return execSync(cmd, {
    encoding: "utf-8",
    maxBuffer: CAPTURE_MAX_BYTES,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: EXEC_TIMEOUT_MS,
  }).trim();
}

function execOk(cmd: string): boolean {
  try {
    execSync(cmd, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

function execTmux(args: string[], input?: string): void {
  execFileSync("tmux", args, {
    input,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: EXEC_TIMEOUT_MS,
  });
}

export function isTmuxAvailable(): boolean {
  return which("tmux") !== null;
}

/** True when a tmux server is already accepting commands on this socket.
 *  `list-sessions` exits 1 with "no server running on <socket>" when it isn't. */
function isTmuxServerRunning(): boolean {
  return execOk("tmux list-sessions");
}

let _cgroupEscapeNeeded: boolean | undefined = undefined;
/** Whether a child started here (the server of a `tmux new-session`, for example) is
 *  inside a restartable, oom-killable `.service` cgroup. */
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

/** The escape belongs to the invocation that STARTS the tmux server. Every
 *  later session is forked by that server and lands in its cgroup whatever
 *  scope its own client was launched into, so wrapping those too buys nothing.
 *  Concurrent founders each get their own scope; tmux elects one server, and
 *  the losers' scopes empty out when their clients exit. */
function serverEscapePrefix(): string {
  return cgroupEscapeNeeded() && !isTmuxServerRunning() ? cgroupEscapePrefix() : "";
}

export function hasSession(handle: string): boolean {
  return execOk(`tmux has-session -t ${quotedTarget(handle)} 2>/dev/null`);
}

/** GC-safe liveness check: true = alive, false = confirmed dead, null = uncertain.
 *  GC should only delete on `false`, never on `null` (timeout, tmux error). */
export function checkSessionAlive(handle: string): boolean | null {
  try {
    execSync(`tmux has-session -t ${quotedTarget(handle)} 2>/dev/null`, {
      stdio: "pipe",
      timeout: EXEC_TIMEOUT_MS,
    });
    return true;
  } catch (e: unknown) {
    // exit code 1 = tmux confirmed session doesn't exist
    if (typeof e === "object" && e !== null && "status" in e && (e as { status: number }).status === 1) {
      return false;
    }
    // timeout, signal, tmux unavailable — can't confirm death
    return null;
  }
}

/** Socket-independent liveness: is the recorded agent process still running?
 *
 *  `tmux has-session` is scoped to ONE tmux socket (the caller's $TMUX), so a
 *  caller on the wrong socket sees every live session as "dead". The OS process
 *  table is global, so a live PID is authoritative regardless of socket. GC uses
 *  this to gate state-file deletion: a session whose process is alive is never
 *  deleted, even if tmux on the current socket can't see it. */
export function isProcessAlive(pid: number | undefined | null): boolean {
  return Boolean(pid && pid > 0 && isPidAlive(pid));
}

export function ensureTrueColorSupport(): void {
  const existing = exec(`tmux show-options -gv terminal-features 2>/dev/null || true`);
  const configured = new Set(existing.split("\n").map((line) => line.trim()).filter(Boolean));
  for (const feature of RGB_TERMINAL_FEATURES) {
    if (configured.has(feature)) continue;
    execSync(`tmux set-option -ag terminal-features '${feature}'`, {
      stdio: "pipe",
      timeout: EXEC_TIMEOUT_MS,
    });
  }
}

/** The `tmux new-session` command line for a managed session, without the cgroup
 *  escape. Pure apart from the two env vars it forwards, so tests can pin it. */
export function newSessionCommand(
  handle: string,
  command: string,
  projectPath: string,
): string {
  // Always given: while tmux loads its configuration, a session without it gets the folder
  // of the client that started the server.
  const cwdArg = `-c ${shellEscape(tmuxFolder(projectPath))}`;
  // Propagate an explicit YACO_HOME into the session so the agent's hooks and
  // wrapper write state to the same runtime root as the launching `yaco`
  // process. tmux new-session against an already-running server does not copy
  // arbitrary caller env vars, so without this an explicit YACO_HOME (tests,
  // multi-root setups) is ignored and the session's state lands in ~/.yaco.
  const yacoHome = process.env["YACO_HOME"];
  const envArg = yacoHome && yacoHome.length > 0 ? `-e ${shellEscape(`YACO_HOME=${yacoHome}`)} ` : "";
  // Propagate the absolute yaco invocation as YACO_BIN so the wrapper's EXIT-trap
  // crash path can run `yaco agent mark-crashed` without depending on the dying
  // shell's PATH. Delivered via tmux -e (not a command prefix): a leading
  // `VAR=val` token would be exec'd by tmux as a program and the pane would die.
  const yacoBin = yacoExecutable();
  const yacoBinArg = yacoBin.length > 0 ? `-e ${shellEscape(`YACO_BIN=${yacoBin}`)} ` : "";
  // -x/-y is the initial detached size; window-size=latest sizes the window
  // to whatever client most recently became active — so the device you're
  // currently using always sees content fit to its own screen.
  return `tmux new-session -d -s "${handle}" ${cwdArg} ${envArg}${yacoBinArg}-x 333 -y 100 ${command}`;
}

export function createSession(handle: string, command: string, cwd?: string): void {
  const projectPath = cwd ?? process.cwd();
  const escape = serverEscapePrefix();
  try {
    execSync(`${escape}${newSessionCommand(handle, command, projectPath)}`, {
      stdio: "pipe",
      cwd: projectPath,
      timeout: EXEC_TIMEOUT_MS,
    });
  } catch (error) {
    // Its own message has the whole command, and with it the prompt.
    const { code, stderr } = error as { code?: string; stderr?: Buffer };
    const reason = String(stderr ?? "").trim() || code || "no reason given";
    if (!which("tmux")) throw new CliError(ErrCode.ENV, "tmux not found on $PATH — install tmux");
    if (reason !== "command too long" && code !== "E2BIG") {
      throw new CliError(ErrCode.INTERNAL, `tmux could not create the session: ${reason}`);
    }
    throw new CliError(ErrCode.INVALID, "tmux takes a command of at most 16 KB: write the prompt to a file, and tell the agent to read it");
  }
  ensureTrueColorSupport();
  execSync(`tmux set-option -t ${quotedTarget(handle)} status off`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
  execSync(`tmux set-option -t ${quotedTarget(handle)} focus-events on`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
  execSync(`tmux set-option -t ${quotedTarget(handle)} allow-passthrough on`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
  execSync(`tmux set-option -t ${quotedTarget(handle)} window-size latest`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
  execSync(`tmux set -t ${quotedTarget(handle)} mouse on`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
}

/** Encode an OSC response as tmux send-keys hex bytes. */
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

/** Detect light/dark appearance for OSC 10/11 replies. Falls back to light. */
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

/** Respond to Codex's startup OSC 10/11 color queries in detached tmux.
 *  tmux pipe-pane sees the real query bytes; replying only after a query avoids
 *  the visible `^[]10;rgb...` echo caused by blind timed input injection. */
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

function listProcesses(): ProcessInfo[] {
  try {
    const output = execSync("ps -eo pid=,ppid=,comm=", {
      encoding: "utf-8",
      timeout: EXEC_TIMEOUT_MS,
    });
    const processes: ProcessInfo[] = [];
    for (const line of output.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (!match) continue;
      processes.push({
        pid: parseInt(match[1]!, 10),
        ppid: parseInt(match[2]!, 10),
        command: match[3]!.trim(),
      });
    }
    return processes;
  } catch {
    return [];
  }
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

/** Get the actual agent CLI PID from the tmux pane process tree. */
export function getAgentPid(handle: string, preferredCommand?: string): number | null {
  const panePid = getPanePid(handle);
  if (panePid === null) return null;

  return agentPidUnderPane(listProcesses(), panePid, preferredCommand);
}

function agentPidUnderPane(
  processes: readonly ProcessInfo[],
  panePid: number,
  preferredCommand?: string,
): number | null {
  const agentPid = resolveAgentPidFromProcesses(processes, panePid, preferredCommand);
  return agentPid ?? (preferredCommand ? null : panePid);
}

/** The tmux and process facts that resolving a session needs. */
export interface TmuxProbe {
  /** true = alive, false = confirmed gone, null = uncertain (see checkSessionAlive). */
  alive(handle: string): boolean | null;
  agentPid(handle: string, preferredCommand?: string): number | null;
  /** False when the agent surely works, so its screen needs no capture. */
  mayAsk(handle: string): boolean;
}

interface Pane {
  pid: number;
  /** Unix time in seconds. */
  lastOutput: number;
  title: string;
}

/** Each pane of every session, or of one window, by its target, in one call. The target
 *  without a pane is the first one. An empty map means no server (exit 1, as has-session
 *  reports it); null means uncertain. */
function readPanes(window?: string): Map<string, Pane> | null {
  try {
    const target = window === undefined ? ["-a"] : ["-t", window];
    // A session name has no colon.
    const format = "#{session_name}:#{pane_id}:#{pane_pid}:#{window_activity}:#{pane_title}";
    const output = execFileSync("tmux", ["list-panes", ...target, "-F", format], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: EXEC_TIMEOUT_MS,
    });
    const panes = new Map<string, Pane>();
    for (const line of output.split("\n")) {
      const [, name, id, pid, lastOutput, title] = /^([^:]+):(%\d+):(\d+):(\d*):(.*)$/s.exec(line) ?? [];
      if (!name) continue;
      const pane = { pid: Number(pid), lastOutput: Number(lastOutput), title: title! };
      panes.set(paneTarget(name, id), pane);
      if (!panes.has(paneTarget(name))) panes.set(paneTarget(name), pane);
    }
    return panes;
  } catch (e: unknown) {
    const status = typeof e === "object" && e !== null && "status" in e ? (e as { status: number }).status : null;
    return status === 1 ? new Map() : null;
  }
}

/** An agent that works draws its time each second. */
const STILL_S = 5;
/** Codex blinks its title while a dialog waits. */
const ASKING_TITLE = /^\[ [.!] \] Action Required/;

const paneMayAsk = (pane: Pane | undefined): boolean =>
  pane !== undefined && (Date.now() / 1000 - pane.lastOutput >= STILL_S || ASKING_TITLE.test(pane.title));

/** False when the agent surely works, so its screen needs no capture. */
export function mayAsk(handle: string): boolean {
  const target = agentTarget(handle);
  return paneMayAsk(readPanes(target)?.get(target));
}

/** The sessions of the tmux server; none when it cannot tell. */
export function listTmuxSessions(): TmuxSession[] {
  try {
    return parseSessions(execFileSync("tmux", LIST_SESSIONS, {
      encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: EXEC_TIMEOUT_MS,
    }));
  } catch {
    return [];
  }
}

/** Read tmux panes and the process table once, for a command that resolves
 *  many sessions. The cost is at most two spawns, whatever the session count;
 *  the process table is read only when a pane needs it. */
export function snapshotTmuxProbe(): TmuxProbe {
  const panes = readPanes();
  let processes: ProcessInfo[] | undefined;
  return {
    alive: (handle) => (panes ? panes.has(agentTarget(handle)) : null),
    agentPid: (handle, preferredCommand) => {
      const panePid = panes?.get(agentTarget(handle))?.pid;
      if (panePid === undefined) return null;
      processes ??= listProcesses();
      return agentPidUnderPane(processes, panePid, preferredCommand);
    },
    mayAsk: (handle) => paneMayAsk(panes?.get(agentTarget(handle))),
  };
}

const PASTE_CHUNK_CHARS = 500;

/** Split text into pastes of at most one line and PASTE_CHUNK_CHARS characters.
 *  Claude Code folds one paste of ~800 characters or 4 lines into a
 *  `[Pasted text]` block, which the prompt receives wrapped in a tag: a slash
 *  command in it does not run. Small pastes stay inline text. */
export function pasteChunks(text: string): string[] {
  return (text.match(/[^\n]*\n|[^\n]+/g) ?? []).flatMap((line) => {
    const chars = Array.from(line);
    const chunks: string[] = [];
    for (let i = 0; i < chars.length; i += PASTE_CHUNK_CHARS) {
      chunks.push(chars.slice(i, i + PASTE_CHUNK_CHARS).join(""));
    }
    return chunks;
  });
}

/** Paste these chunks one after the other, with no Enter. `beforeKey` runs before each
 *  paste, with the number of those that are in the terminal, and can throw to stop there. */
export function pasteText(handle: string, chunks: readonly string[], beforeKey: (pasted: number) => void): void {
  const bufferName = `multmux-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    // Bracketed paste keeps Codex slash-command autocomplete from consuming
    // partial input before the submit key arrives.
    for (const [i, chunk] of chunks.entries()) {
      execTmux(["load-buffer", "-b", bufferName, "-"], chunk);
      beforeKey(i); // Last: the look must be fresh.
      execTmux(["paste-buffer", "-p", "-t", keyTarget(handle), "-b", bufferName]);
    }
  } finally {
    try {
      execTmux(["delete-buffer", "-b", bufferName]);
    } catch { /* best-effort cleanup */ }
  }
}

/** Paste `text`, then each path of `images`, and press Enter. `beforeKey` runs before each
 *  paste and before the Enter, and can throw to stop there: a paste of many lines takes a
 *  while, and a dialog that opened would take the keys. `pasted` says that something is in
 *  the terminal, and `images` how many paths. */
export function sendKeys(
  handle: string,
  text: string,
  beforeKey: (pasted: boolean, images: number) => void = () => {},
  images: readonly string[] = [],
): void {
  const chunks = pasteChunks(text);
  pasteText(handle, [...chunks, ...images], (count) => beforeKey(count > 0, Math.max(count - chunks.length, 0)));
  beforeKey(true, images.length);
  execTmux(["send-keys", "-t", keyTarget(handle), "Enter"]);
}

const VALID_RAW_KEYS = /^[a-zA-Z0-9_-]+$/;

/** Send raw tmux key names (e.g. "Enter", "C-c") without text escaping */
export function sendRawKeys(handle: string, keys: string): void {
  if (!VALID_RAW_KEYS.test(keys)) {
    throw new Error(`Invalid key name: "${keys}"`);
  }
  execTmux(["send-keys", "-t", keyTarget(handle), keys]);
}

export function renameSession(oldHandle: string, newHandle: string): void {
  execSync(`tmux rename-session -t ${quotedTarget(oldHandle)} "${newHandle}"`, { stdio: "pipe", timeout: EXEC_TIMEOUT_MS });
}

/** End the session, or only `pane` of the agent in a session that yaco did not start. The
 *  state can be gone meanwhile, so the caller tells which one. */
export function killSession(handle: string, pane?: string): void {
  execTmux([pane ? "kill-pane" : "kill-session", "-t", paneTarget(handle, pane)]);
}

export function capturePane(
  handle: string,
  lines?: number,
  includeEscapes = false,
): string {
  // -S - captures full scrollback and -S -<n> only n lines of it, always with the whole
  // screen, whose last rows can be blank. -p prints to stdout, -e keeps ANSI escapes.
  const escapeFlag = includeEscapes ? " -e" : "";
  const raw = exec(`tmux capture-pane -t ${quotedTarget(handle)} -p${escapeFlag} -S -${lines ?? ""}`);
  if (lines === undefined) return raw;
  const allLines = raw.split("\n");
  return allLines.slice(-lines).join("\n");
}

/** What the pane shows now, with its escape sequences and without the scrollback. */
export function captureScreen(handle: string): string {
  return execFileSync("tmux", ["capture-pane", "-p", "-e", "-t", agentTarget(handle)], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: EXEC_TIMEOUT_MS,
  });
}
