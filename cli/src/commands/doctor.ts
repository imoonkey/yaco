/** `skip` means that there is nothing to check yet, and changes no exit code. With `--json` the
 * envelope is always `ok:true`, and only the exit code tells a failure: so it ends the process
 * itself. -> See: `doc/main/cli/doctor.md` */
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import {
  existsSync,
  lstatSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { listSkillNames, PACKAGE_ROOT, PACKAGED_SKILLS_DIR, packagedAssetPath, packageVersion } from "../package-root.ts";
import { isExecutable, which } from "../lib/core/which.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { CliError, ErrCode } from "../lib/core/errors.ts";
import { emit } from "../lib/core/json.ts";
import {
  agentWrapperPath,
  getYacoHome,
  projectsRegistryPath,
  readProjects,
  TASKS_DIR,
} from "../lib/core/paths/index.ts";
import { loadTaskStore, validateGraph } from "../lib/core/task/index.ts";
import { oldLayoutHint } from "../lib/core/task/read.ts";
import { listProviders } from "../lib/core/agent/providers/index.ts";
import { userHome } from "../lib/core/agent/providers/provider-home.ts";

const HELP = `yaco doctor — run YACO health checks

Usage:
  yaco doctor [--repo <path>] [--json]
  yaco doctor --help

Flags:
  --repo <path>   Repo to use for the task-graph check (default: cwd or
                  \$YACO_REPO_ROOT)
  --json          Emit {ok:true, data:{checks, summary}} on stdout (always —
                  doctor never returns an error envelope; exit code is 1 when
                  any check failed, 0 otherwise)

Reports the status of: binary, version, yaco-home, registry, skills-link,
agent-hook-config, agent-wrapper, tmux, git, providers, task-graph.
`;

export type CheckStatus = "pass" | "fail" | "skip";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorReport {
  checks: CheckResult[];
  summary: { pass: number; fail: number };
}

/** A contract with the callers of `--json`. */
export const REQUIRED_CHECKS = [
  "binary",
  "version",
  "yaco-home",
  "registry",
  "skills-link",
  "agent-hook-config",
  "agent-wrapper",
  "tmux",
  "git",
  "providers",
  "task-graph",
] as const;

function pass(name: string, detail: string): CheckResult {
  return { name, status: "pass", detail };
}
function fail(name: string, detail: string): CheckResult {
  return { name, status: "fail", detail };
}
function skip(name: string, detail: string): CheckResult {
  return { name, status: "skip", detail };
}

/** The `yaco` that a user and the skills run. The detail names this package when that is another
 * one, for example an older one earlier on $PATH: all other checks are about this package. */
function checkBinary(): CheckResult {
  const path = which("yaco");
  if (!path) {
    const self = process.argv[1] ?? "";
    const dir = basename(self) === "yaco" ? dirname(self) : "the bin directory of its npm prefix";
    return fail("binary", `\`yaco\` not on $PATH — add ${dir} to it`);
  }
  if (!isExecutable(path)) return fail("binary", `${path} is not executable`);
  const note = resolvesInside(path, packagedAssetPath("bin", "yaco.mjs")) ? "" : ` (another yaco than this one, ${PACKAGE_ROOT})`;
  return pass("binary", `${path}${note}`);
}

function checkVersion(): CheckResult {
  try {
    return pass("version", packageVersion());
  } catch (error) {
    return fail("version", `cannot read package.json: ${(error as Error).message}`);
  }
}

function checkYacoHome(): CheckResult {
  const home = getYacoHome();
  if (!existsSync(home)) return fail("yaco-home", `${home} missing — run \`yaco install\``);
  try {
    const st = statSync(home);
    if (!st.isDirectory()) return fail("yaco-home", `${home} is not a directory`);
  } catch (e) {
    return fail("yaco-home", `${home}: ${(e as Error).message}`);
  }
  return pass("yaco-home", home);
}

/** No file is no error: a user of the npm package can have no project yet. */
function checkRegistry(): CheckResult {
  const path = projectsRegistryPath();
  if (!existsSync(path)) {
    return skip("registry", `${path} absent — no projects registered yet (\`yaco project add\`)`);
  }
  try {
    const projects = readProjects();
    return pass("registry", `${path} (${projects.length} project(s))`);
  } catch (e) {
    return fail("registry", `${path}: ${(e as Error).message}`);
  }
}

/** Each skill of this package must resolve in ~/.claude/skills; a real folder of the same name is
 * of the user. It never skips: a package without its skills is broken. */
function checkSkillsLink(): CheckResult {
  const name = "skills-link";
  const claudeSkills = join(userHome(), ".claude", "skills");
  const skillsDir = PACKAGED_SKILLS_DIR;
  let manifestIsDir = false;
  try { manifestIsDir = statSync(skillsDir).isDirectory(); } catch { /* missing */ }
  if (!manifestIsDir) {
    return fail(name, `${skillsDir} missing or not a directory — this yaco-cli installation is incomplete (reinstall it)`);
  }
  let st;
  try {
    st = lstatSync(claudeSkills);
  } catch {
    return fail(name, `${claudeSkills}: missing — run \`yaco install\``);
  }
  if (st.isSymbolicLink()) {
    return fail(
      name,
      `${claudeSkills} is a whole-directory symlink (legacy layout) — re-run \`yaco install\` to migrate to per-skill links`,
    );
  }
  if (!st.isDirectory()) return fail(name, `${claudeSkills}: not a directory`);
  // The list from which `yaco install` makes the links, in the same order.
  let skills: string[];
  try {
    skills = listSkillNames(skillsDir);
  } catch (e) {
    return fail(name, `cannot read ${skillsDir}: ${(e as Error).message}`);
  }
  const missing = skills.filter((s) => !existsSync(join(claudeSkills, s)));
  if (missing.length > 0) {
    const shown = missing.slice(0, 3).join(", ");
    const more = missing.length > 3 ? `, +${missing.length - 3} more` : "";
    return fail(name, `${missing.length} skill link(s) missing (${shown}${more}) — re-run \`yaco install\``);
  }
  // The install keeps what the user has under the same name, so the report says how many are not
  // ours.
  const overrides = skills.filter((s) => !resolvesInside(join(claudeSkills, s), join(skillsDir, s)));
  const note = overrides.length > 0 ? `; ${overrides.length} user override(s)` : "";
  return pass(name, `${claudeSkills} (${skills.length} skills from ${skillsDir}${note})`);
}

/** By the physical path, so a link to the same file is no override. */
function resolvesInside(entry: string, target: string): boolean {
  try {
    return realpathSync(entry) === realpathSync(target);
  } catch {
    return false;
  }
}

/** Passes when one provider has the hooks of yaco and none has a broken config. */
function checkAgentHookConfig(): CheckResult {
  const installed: string[] = [];
  const missing: string[] = [];
  const broken: string[] = [];
  for (const provider of listProviders()) {
    if (!provider.hooks) continue;
    const state = provider.hooks.state();
    if (state.kind === "installed") installed.push(provider.id);
    else if (state.kind === "missing") missing.push(provider.id);
    else broken.push(state.reason);
  }
  if (broken.length > 0) return fail("agent-hook-config", broken.join("; "));
  if (installed.length === 0) {
    return fail("agent-hook-config", "no yaco hooks in the provider configs — run `yaco install`");
  }
  const detail = missing.length > 0
    ? `${installed.join(" + ")} hooks installed (${missing.join(", ")} missing)`
    : `${installed.join(" + ")} hooks installed`;
  return pass("agent-hook-config", detail);
}

function checkAgentWrapper(): CheckResult {
  const path = agentWrapperPath();
  if (!existsSync(path)) return fail("agent-wrapper", `${path} missing — run \`yaco install\``);
  if (!isExecutable(path)) return fail("agent-wrapper", `${path} not executable`);
  return pass("agent-wrapper", path);
}

/** A program that hangs must not stop the whole run. */
const PROBE_TIMEOUT_MS = 3000;

/** `timeout` is not `broken`: a slow machine must not look like a dead binary. */
type Probe =
  | { kind: "ok"; version: string }
  | { kind: "broken"; reason: string }
  | { kind: "timeout" };

/** The smallest call that loads the program and its libraries: a file with the executable bit can
 * still fail to load. `tmux -V` starts no server. */
const TMUX_VERSION_FLAG = "-V";
const VERSION_FLAG = "--version";

/** `spawnSync` takes `detached` too, but its types do not have it. */
type ProbeSpawnOptions = SpawnSyncOptionsWithStringEncoding & { detached: boolean };

/** Always, because a binary that forked can leave children after each outcome, and `timeout`
 * kills only the binary. The guard is necessary: `spawnSync` gives pid 0 when it could not start
 * it, for example with a bad shebang, and `kill(-0)` would end yaco itself. */
function reapProbeGroup(pid: number | undefined): void {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch { /* ESRCH — the group is already gone, which is the normal case */ }
}

function firstLine(out: string | null): string {
  return (out ?? "").split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
}

/** Not in `which()`, which `agent status` and `agent start` also use: a provider needs hundreds
 * of milliseconds to start. `env` is explicit, because the tests change `process.env.PATH`. */
function probeExecutable(path: string, flag: string): Probe {
  const options: ProbeSpawnOptions = {
    encoding: "utf-8",
    env: { ...process.env },
    timeout: PROBE_TIMEOUT_MS,
    // A group of its own, so that all it started can be ended together.
    detached: true,
  };
  const r = spawnSync(path, [flag], options);
  reapProbeGroup(r.pid);
  const err = r.error as NodeJS.ErrnoException | undefined;
  // Node gives ETIMEDOUT only for the time limit.
  if (err?.code === "ETIMEDOUT") return { kind: "timeout" };
  if (err) return { kind: "broken", reason: err.message };
  if (r.status !== 0 || r.signal !== null) {
    // What the binary said tells the reason, for example `dyld: Library not loaded`.
    const how = r.signal !== null ? `killed by ${r.signal}` : `exit ${r.status}`;
    const said = firstLine(r.stderr) || firstLine(r.stdout);
    return { kind: "broken", reason: said.length > 0 ? `${how}: ${said}` : how };
  }
  // Exit 0 without output is no version.
  return { kind: "ok", version: firstLine(r.stdout) || firstLine(r.stderr) };
}

function versionOrSilence(version: string): string {
  return version.length > 0 ? version : "no version output";
}

/** A file that does not run fails too, for example a Homebrew link to a library that is gone. A
 * pass has the version that the binary printed: two versions of tmux on one machine do not work
 * together. */
function checkCommand(name: string, flag: string, hint: string): CheckResult {
  const path = which(name);
  if (!path) return fail(name, hint);
  const probe = probeExecutable(path, flag);
  if (probe.kind === "timeout") {
    return fail(name, `${path}: \`${name} ${flag}\` did not answer within ${PROBE_TIMEOUT_MS}ms`);
  }
  if (probe.kind === "broken") {
    return fail(name, `${path}: cannot execute — ${probe.reason}`);
  }
  return pass(name, `${path} (${versionOrSilence(probe.version)})`);
}

function checkTmux(): CheckResult {
  return checkCommand("tmux", TMUX_VERSION_FLAG, "tmux not on $PATH — agent sessions will not start");
}

function checkGit(): CheckResult {
  return checkCommand("git", VERSION_FLAG, "git not on $PATH");
}

/** Never a failure, because `yaco install` stops at each one, and it cannot install a provider.
 * The text tells "not installed" from "installed but cannot execute". */
function checkProviders(): CheckResult {
  const usable: string[] = [];
  const phrases: string[] = [];
  for (const provider of listProviders()) {
    const path = which(provider.executable);
    if (!path) {
      phrases.push(`${provider.id} not installed`);
      continue;
    }
    const probe = probeExecutable(path, VERSION_FLAG);
    if (probe.kind === "ok") {
      usable.push(provider.id);
      phrases.push(`${provider.id}=${path} (${versionOrSilence(probe.version)})`);
    } else if (probe.kind === "timeout") {
      phrases.push(
        `${provider.id}=${path} installed but did not answer \`${VERSION_FLAG}\` within ${PROBE_TIMEOUT_MS}ms`,
      );
    } else {
      phrases.push(`${provider.id}=${path} installed but cannot execute: ${probe.reason}`);
    }
  }
  const detail = phrases.join("; ");
  if (usable.length === 0) {
    return skip("providers", `no usable provider (${detail}) — install one before starting agents`);
  }
  return pass("providers", detail);
}

/** Null when `path` is not there. `existsSync` also denies a path below a dangling link or a
 * folder without permission, so this looks at each folder from `path` up. */
function unreadableReason(path: string): string | null {
  for (let cur = path; ; cur = dirname(cur)) {
    let entry: ReturnType<typeof lstatSync>;
    try {
      entry = lstatSync(cur);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== "ENOENT") return err.message;
      if (dirname(cur) === cur) return null;
      continue;
    }
    if (!entry.isSymbolicLink() || existsSync(cur)) return null;
    return cur === path ? "dangling symlink" : `dangling symlink at ${cur}`;
  }
}

async function checkTaskGraph(repoRoot: string): Promise<CheckResult> {
  try {
    // A wrong `--repo` is an error, and not a repo without tasks. It also ends the climb in
    // `unreadableReason` at the repo.
    if (!existsSync(repoRoot)) {
      return fail("task-graph", `${repoRoot}: repo root does not exist`);
    }
    const tasksPath = join(repoRoot, TASKS_DIR);
    if (!existsSync(tasksPath)) {
      // No tasks are no error, so `yaco install` works in a new clone. Tasks that are there but
      // cannot be read, or are not valid, fail.
      const reason = unreadableReason(tasksPath);
      if (reason === null) {
        const next = await oldLayoutHint(repoRoot) ?? "no task graph yet (`yaco task set` creates one)";
        return skip("task-graph", `${tasksPath} absent — ${next}`);
      }
      return fail("task-graph", `${tasksPath}: ${reason}`);
    }
    const store = await loadTaskStore(tasksPath);
    const report = validateGraph(store.tasks);
    if (report.malformed) {
      const problems = report.details ?? {};
      const count = Object.values(problems).flat().length;
      return fail("task-graph", `${count} integrity problem(s) in ${tasksPath}`);
    }
    // Named, but no failure: one old field must not stop `yaco install`. -> See:
    // `ValidationReport.malformed`
    const stale = report.details?.staleBlockReason.length ?? 0;
    if (stale > 0) {
      return pass(
        "task-graph",
        `${tasksPath} ok — ${stale} task(s) carry a stale blockReason ` +
          "(`yaco task validate` lists them)",
      );
    }
    return pass("task-graph", `${tasksPath} ok`);
  } catch (e) {
    return fail("task-graph", (e as Error).message);
  }
}

export function resolveDoctorRepo(repoFlag?: string): string {
  if (repoFlag && repoFlag.length > 0) return repoFlag;
  const env = process.env["YACO_REPO_ROOT"];
  if (env && env.length > 0) return env;
  return process.cwd();
}

export async function runAllChecks(repoRoot?: string): Promise<DoctorReport> {
  const resolvedRepo = resolveDoctorRepo(repoRoot);
  const checks: CheckResult[] = [
    checkBinary(),
    checkVersion(),
    checkYacoHome(),
    checkRegistry(),
    checkSkillsLink(),
    checkAgentHookConfig(),
    checkAgentWrapper(),
    checkTmux(),
    checkGit(),
    checkProviders(),
    await checkTaskGraph(resolvedRepo),
  ];
  const summary = { pass: 0, fail: 0 };
  for (const c of checks) {
    if (c.status === "pass") summary.pass++;
    else if (c.status === "fail") summary.fail++;
    // A skip is in neither count.
  }
  return { checks, summary };
}

function renderText(report: DoctorReport): string {
  const lines: string[] = ["yaco doctor"];
  for (const c of report.checks) {
    const tag = c.status === "pass" ? "PASS " : c.status === "fail" ? "FAIL " : "SKIP ";
    lines.push(`  ${tag} ${c.name.padEnd(20)} ${c.detail}`);
  }
  lines.push(`  ${report.summary.pass} pass, ${report.summary.fail} fail`);
  return lines.join("\n") + "\n";
}

export async function handleDoctor(
  argv: string[],
  outer: { json: boolean },
): Promise<Result<unknown>> {
  let json = outer.json;
  let repoFlag: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return ok({ help: HELP });
    if (a === "--json") { json = true; continue; }
    if (a === "--repo" || a.startsWith("--repo=")) {
      const v = a.startsWith("--repo=") ? a.slice("--repo=".length) : argv[++i];
      if (!v) throw new CliError(ErrCode.USAGE, "--repo requires a value");
      repoFlag = v;
      continue;
    }
    throw new CliError(ErrCode.USAGE, `unknown doctor flag: ${a}`);
  }
  const report = await runAllChecks(repoFlag);
  // Always the envelope of a success. The dispatcher would make an error envelope from an exit code
  // that is not 0.
  if (json) {
    emit({ ok: true, data: report });
    process.exit(report.summary.fail > 0 ? 1 : 0);
  }
  process.stdout.write(renderText(report));
  process.exit(report.summary.fail > 0 ? 1 : 0);
}
