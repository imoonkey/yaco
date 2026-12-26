/** A machine for `restore`: the real CLI, wrapper and tmux, with stand-ins for Claude and Codex. HOME, YACO_HOME and
 *  the tmux socket are its own, and nothing of `$TMUX` of the caller comes in. */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { SessionState } from "../../src/lib/core/agent/model.ts";
import { CLI_ENTRY } from "./cli-process.ts";

/** Its conversation is `<uuid part>-<handle>` or the resumed one. A prompt with "work" keeps it at work, one
 *  with "ask" opens a permission request; any other is answered. It ends as Claude does on a signal. */
const STUB = `#!/bin/bash
args="$*"
case "$args" in *"--resume "*) id="\${args#*--resume }"; id="\${id%% *}" ;; *) id="$CRASH_WORLD_ID-$YACO_AGENT_HANDLE" ;; esac
printf '%s\\n' "\${args//$'\\n'/ }" >> "$HOME/args-$id"
[ -f "$HOME/refuse" ] && { echo "stub: not signed in"; exit 1; }
mode="$(cat "$HOME/mode-$id" 2>/dev/null || cat "$HOME/mode" 2>/dev/null || echo bypassPermissions)"
hook() { echo "{\\"session_id\\":\\"$id\\",\\"prompt_id\\":\\"$$\\",\\"permission_mode\\":\\"$mode\\",\\"reason\\":\\"other\\"$2}" | "$YACO_BIN" agent hook-event "$1"; }
record="$HOME/.claude/sessions/$$.json"
trap 'hook SessionEnd; rm -f "$record"; exit 0' TERM HUP
log="$HOME/.claude/projects/$(pwd | sed 's/[^A-Za-z0-9]/-/g')"; mkdir -p "$log" "$HOME/.claude/sessions"
started="$(cut -d" " -f22 "/proc/$$/stat" 2>/dev/null)"
echo "{\\"pid\\":$$,\\"sessionId\\":\\"$id\\",\\"procStart\\":\\"$started\\"}" > "$record"
echo "{\\"type\\":\\"user\\",\\"sessionId\\":\\"$id\\"}" >> "$log/$id.jsonl"
[ -f "$HOME/slow" ] && { sleep "$(cat "$HOME/slow")" & wait $!; }
[ -f "$HOME/dialog" ] && { printf 'A new version is there. Update?\\n 1. Yes\\n 2. No\\n'; while true; do sleep 1 & wait $!; done; }
hook SessionStart
case " $args " in
  *" work "*|*"<yaco-message"*) hook UserPromptSubmit ',"prompt":"work"' ;;
  *" ask "*) hook UserPromptSubmit ',"prompt":"ask"'; hook PermissionRequest ',"tool_name":"Bash","tool_input":{"command":"ls"}' ;;
esac
printf '\\n❯ \\n'
while true; do
  IFS= read -r -t 1 line; code=$?
  [ "$line" = "/exit" ] && { rm -f "$record"; exit 0; }
  [ "$line" = "/die" ] && { rm -f "$record"; exit 9; }
  [ "$code" -gt 128 ] || [ "$code" = 0 ] || exit 0
done
`;

/** Codex: its conversation and its log begin with the first prompt, it keeps the log open, and it takes a
 *  \`/rename\`. */
const CODEX_STUB = `#!/bin/bash
id=""; prompt=""; previous=""
for arg in "$@"; do
  case "$previous" in resume) id="$arg" ;; -c|-s|-a|-m) ;; *) case "$arg" in -*|resume) ;; *) prompt="$arg" ;; esac ;; esac
  previous="$arg"
done
mkdir -p "$HOME/.codex/sessions/2026/01/01"
begin() {
  [ -n "$id" ] || { sum=$(echo "$CRASH_WORLD_ID-$YACO_AGENT_HANDLE" | md5sum); id="\${sum:0:8}-\${sum:8:4}-4\${sum:13:3}-8\${sum:17:3}-\${sum:20:12}"; }
  log="$HOME/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-$id.jsonl"
  exec 9>>"$log"
  printf '%s\\n' "\${*//$'\\n'/ }" >> "$HOME/args-$id"
  hook SessionStart
}
hook() { echo "{\\"session_id\\":\\"$id\\",\\"turn_id\\":\\"$$\\",\\"permission_mode\\":\\"bypassPermissions\\",\\"transcript_path\\":\\"$log\\"$2}" | "$YACO_BIN" agent hook-event "$1"; }
[ -n "$id$prompt" ] && begin "$@"
[ -n "$prompt" ] && hook UserPromptSubmit ',"prompt":"work"'
while true; do
  printf '\\033[1m›\\033[0m '
  while true; do IFS= read -r -t 1 line; code=$?; [ "$code" -gt 128 ] || break; done
  [ "$code" = 0 ] || exit 0
  case "$line" in
    "/rename "*) echo "{\\"thread_name\\":\\"\${line#/rename }\\",\\"updated_at\\":\\"$(date -u +%Y-%m-%dT%H:%M:%S.999Z)\\"}" >> "$HOME/.codex/session_index.jsonl" ;;
    /exit) exit 0 ;;
  esac
done
`;

export interface Envelope { status: number; data: any; error: string }

/** `cli`: another yaco, such as the one before this. */
export function crashWorld(cli = CLI_ENTRY) {
  const root = mkdtempSync("/tmp/yrestore-"); // Short: a socket path has about 100 characters.
  const at = (...parts: string[]) => join(root, ...parts);
  const id = `c${process.pid}-${root.slice(-6)}`;
  for (const dir of ["demo", "bin", "tmux", "home", "yaco/sessions"]) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
  symlinkSync(process.execPath, at("bin", "node"));
  writeFileSync(at("bin", "claude"), STUB);
  writeFileSync(at("bin", "codex"), CODEX_STUB);
  writeFileSync(at("bin", "yaco"), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`);
  for (const name of ["claude", "codex", "yaco"]) chmodSync(at("bin", name), 0o755);
  const outside = (process.env["PATH"] ?? "").split(delimiter).filter((dir) => dir && !dir.startsWith(homedir()));
  const env: NodeJS.ProcessEnv = {
    PATH: [at("bin"), ...outside].join(delimiter), HOME: at("home"), YACO_HOME: at("yaco"), YACO_PATH: at("bin", "yaco"),
    TMUX_TMPDIR: at("tmux"), TERM: "xterm-256color", LANG: "C.UTF-8", CRASH_WORLD_ID: id,
  };
  // The login shell of the wrapper would put the real claude first.
  writeFileSync(at("home", ".bash_profile"), `export PATH="${env["PATH"]}"\n`);

  const socket = at("tmux", `tmux-${process.getuid!()}`, "default");
  const tmux = (...args: string[]) => spawnSync("tmux", ["-S", socket, ...args], { env, encoding: "utf-8" });
  const file = (handle: string) => at("yaco", "sessions", `${handle}.json`);
  const read = (path: string): SessionState => JSON.parse(readFileSync(path, "utf-8"));
  const handles = () => readdirSync(at("yaco", "sessions")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
  const lostDir = at("yaco", "sessions", ".lost");

  const yaco = (args: string[], extra: NodeJS.ProcessEnv = {}): Promise<Envelope> => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "agent", ...args, "--json"], { cwd: at("demo"), env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", error = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("close", (status) => resolve({ status: status ?? -1, data: out ? JSON.parse(out).data : null, error }));
  });
  const until = async (what: string, test: () => boolean, limitMs = 20_000): Promise<void> => {
    for (const end = Date.now() + limitMs; Date.now() < end; await sleep(50)) if (test()) return;
    throw new Error(`timeout: ${what}`);
  };
  const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  /** Never 0, which is a signal to the caller itself. */
  const pidOf = (text: string): number => {
    if (!/^[1-9]\d+\s*$/.test(text)) throw new Error(`no process: "${text}"`);
    return Number(text);
  };
  const serverPid = () => pidOf(tmux("display-message", "-p", "#{pid}").stdout);
  /** The wrappers and agents of this world, each with the handle in its environment or its arguments. */
  const processes = () => spawnSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf-8", maxBuffer: 64 << 20 }).stdout
    .split("\n").filter((line) => line.includes(at("yaco", "agent-wrapper.sh")) || line.includes(`${at("bin", "claude")}`) || line.includes(at("bin", "codex")));

  const startAgent = async (provider: string, name: string, args: string[]): Promise<SessionState> => {
    const { status, data, error } = await yaco(["start", provider, "--name", name, ...args]);
    if (status !== 0) throw new Error(`start ${name}: ${error}`);
    return data;
  };

  return {
    at, env, id, tmux, file, handles, yaco, until, isAlive, serverPid, processes, lostDir,
    panePid: (handle: string) => pidOf(tmux("list-panes", "-t", `=${handle}:`, "-F", "#{pane_pid}").stdout),
    agentPid: (handle: string) => pidOf(String(read(file(handle)).pid)),
    state: (handle: string) => read(file(handle)),
    change: (handle: string, change: object) => writeFileSync(file(handle), JSON.stringify({ ...read(file(handle)), ...change })),
    lost: (): SessionState[] => existsSync(lostDir) ? readdirSync(lostDir).filter((name) => name.endsWith(".json")).map((name) => read(join(lostDir, name))) : [],
    live: () => tmux("list-sessions", "-F", "#{session_name}").stdout.split("\n").filter(Boolean).sort(),
    /** The arguments of each start of a conversation. */
    startsOf: (conversation: string) => existsSync(at("home", `args-${conversation}`)) ? readFileSync(at("home", `args-${conversation}`), "utf-8").trim().split("\n") : [],
    start: (name: string, ...args: string[]) => startAgent("claude", name, args),
    startCodex: (name: string, ...args: string[]) => startAgent("codex", name, args),
    /** Until each wrapper and agent of now has ended. A restore that runs can start more meanwhile. */
    async crash(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
      const pids = processes().map((line) => pidOf(line.trim().split(" ")[0]!));
      process.kill(serverPid(), signal);
      await until("the end of each process", () => !pids.some(isAlive));
    },
    async destroy(): Promise<void> {
      tmux("kill-server");
      // A late hook makes the folder again.
      await until("the end of each process", () => processes().length === 0).catch(() => {});
      await sleep(300);
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
export type CrashWorld = ReturnType<typeof crashWorld>;
