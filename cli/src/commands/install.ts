/** Everything comes from the installed package, so no checkout is necessary; a second run changes
 * nothing. -> See: `doc/main/cli/install.md` */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

import { CliError, ErrCode } from "../lib/core/errors.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { dual } from "../lib/core/render.ts";
import {
  agentWrapperPath,
  getYacoHome,
  projectsRegistryPath,
  type Project,
} from "../lib/core/paths/index.ts";
import { readProjectsToChange, updateProjects } from "../lib/core/project/registry.ts";
import { listSkillNames, PACKAGED_SKILLS_DIR } from "../package-root.ts";
import { ensureAgentWrapperScript, readAgentWrapperScript } from "../lib/core/agent/lifecycle.ts";
import { listProviders } from "../lib/core/agent/providers/index.ts";
import { userHome } from "../lib/core/agent/providers/provider-home.ts";
import { runAllChecks, type DoctorReport } from "./doctor.ts";

const HELP = `yaco install — install or refresh YACO on this machine

Usage:
  yaco install [options]

Options:
  --cli-only       Skip the workspace-root npm install (the app's dependencies)
  --skip-hooks     Skip merging provider hooks into ~/.claude + ~/.codex
                   (the wrapper script is still written)
  --no-registry    Do not upsert this repo into \${YACO_HOME}/projects.json
  --skip-links     Do not write the ~/.claude/skills per-skill links or the
                   ~/.agents/skills symlink
  --skip-doctor    Do not run \`yaco doctor\` after install
  --dry-run        Print planned actions to stderr without changing files
  --repo <path>    Override the repo root (default: \$YACO_REPO_ROOT or cwd)
  --bin-dir <path> Override the bin dir for legacy symlink cleanup
                   (default: \$YACO_BIN_DIR or \$HOME/.local/bin)
  --force          Overwrite existing global links + project registry entry
                   whose targets differ from this install (default: refuse)
  --json           Emit the {ok,data}/{ok,error} envelope
  --help           Show this help
`;

interface InstallOptions {
  cliOnly: boolean;
  skipHooks: boolean;
  noRegistry: boolean;
  skipLinks: boolean;
  skipDoctor: boolean;
  dryRun: boolean;
  force: boolean;
  repoRoot?: string;
  binDir?: string;
  json: boolean;
}

export interface InstallReport {
  repoRoot: string;
  binDir: string;
  yacoHome: string;
  dryRun: boolean;
  actions: string[];
  doctor?: DoctorReport;
}

function defaultOptions(): InstallOptions {
  return {
    cliOnly: false,
    skipHooks: false,
    noRegistry: false,
    skipLinks: false,
    skipDoctor: false,
    dryRun: false,
    force: false,
    json: false,
  };
}

function parseOpts(argv: string[]): InstallOptions {
  const out = defaultOptions();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    switch (a) {
      case "--cli-only": out.cliOnly = true; continue;
      case "--skip-hooks": out.skipHooks = true; continue;
      case "--no-registry": out.noRegistry = true; continue;
      case "--skip-links": out.skipLinks = true; continue;
      case "--skip-doctor": out.skipDoctor = true; continue;
      case "--dry-run": out.dryRun = true; continue;
      case "--force": out.force = true; continue;
      case "--json": out.json = true; continue;
    }
    if (a === "--repo" || a.startsWith("--repo=")) {
      const v = a.startsWith("--repo=") ? a.slice("--repo=".length) : argv[++i];
      if (!v) throw new CliError(ErrCode.USAGE, "--repo requires a value");
      out.repoRoot = v; continue;
    }
    if (a === "--bin-dir" || a.startsWith("--bin-dir=")) {
      const v = a.startsWith("--bin-dir=") ? a.slice("--bin-dir=".length) : argv[++i];
      if (!v) throw new CliError(ErrCode.USAGE, "--bin-dir requires a value");
      out.binDir = v; continue;
    }
    throw new CliError(ErrCode.USAGE, `unknown install flag: ${a}`);
  }
  return out;
}

function resolveRepoRoot(opt?: string): string {
  if (opt && opt.length > 0) return resolve(opt);
  const env = process.env["YACO_REPO_ROOT"];
  if (env && env.length > 0) return resolve(env);
  return resolve(process.cwd());
}

function resolveBinDir(opt?: string): string {
  if (opt && opt.length > 0) return resolve(opt);
  const env = process.env["YACO_BIN_DIR"];
  if (env && env.length > 0) return resolve(env);
  return join(userHome(), ".local", "bin");
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function pathKind(p: string): "missing" | "symlink" | "other" {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? "symlink" : "other";
  } catch {
    return "missing";
  }
}

/** A link to another place is a CONFLICT without `force`: an install from a worktree would move
 * the global links of the user there, and they would break when it goes. */
function upsertSymlink(
  linkPath: string,
  target: string,
  force: boolean,
  actions: string[],
  dryRun: boolean,
): void {
  const kind = pathKind(linkPath);
  if (kind === "other") {
    throw new CliError(
      ErrCode.IO,
      `refusing to replace non-symlink at ${linkPath} (move it aside and re-run)`,
    );
  }
  if (kind === "symlink") {
    let current: string | null = null;
    try { current = readlinkSync(linkPath); } catch { /* fall through */ }
    if (current !== null) {
      const sameTarget = realpathOr(resolveLinkTarget(linkPath, current)) === realpathOr(target);
      if (sameTarget) return;
      if (!force) {
        throw new CliError(
          ErrCode.CONFLICT,
          `${linkPath} already points at ${current}; refusing to retarget to ${target} (re-run with --force, or --skip-links to leave it alone)`,
          { linkPath, currentTarget: current, newTarget: target },
        );
      }
    }
    if (dryRun) {
      actions.push(`relink ${linkPath} -> ${target}`);
      return;
    }
    unlinkSync(linkPath);
  } else if (dryRun) {
    actions.push(`symlink ${linkPath} -> ${target}`);
    return;
  }
  mkdirSync(dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath);
  actions.push(`symlink ${linkPath} -> ${target}`);
}

function removeLegacySymlink(p: string, actions: string[], dryRun: boolean): void {
  if (pathKind(p) !== "symlink") return;
  if (dryRun) {
    actions.push(`remove legacy symlink ${p}`);
    return;
  }
  unlinkSync(p);
  actions.push(`removed legacy symlink ${p}`);
}

/** The write is in `ensureAgentWrapperScript`, because live sessions run this file. This adds the
 * report, also for `--dry-run`. */
function installAgentWrapper(actions: string[], dryRun: boolean): void {
  const path = agentWrapperPath();
  if (dryRun) {
    // Read it also for a plan: a package without the file fails here, as the real run does.
    const content = readAgentWrapperScript();
    if (!existsSync(path)) actions.push(`write ${path}`);
    else if (readFileSync(path, "utf-8") !== content) actions.push(`update ${path}`);
    return;
  }
  if (ensureAgentWrapperScript()) actions.push(`wrote ${path}`);
}

/** The path itself when it does not exist. Only to compare paths. */
export function realpathOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** By the name in the manifest, and not by the folders: another repo can have an `agent-config/`
 * too. */
export const CLI_PACKAGE_NAME = "yaco-cli";
function isYacoCheckout(repoRoot: string): boolean {
  try {
    const manifest = readFileSync(join(repoRoot, "cli", "package.json"), "utf-8");
    return (JSON.parse(manifest) as { name?: unknown }).name === CLI_PACKAGE_NAME;
  } catch {
    return false;
  }
}

/** Refuses a malformed registry, because a write would lose the other projects. Another path of
 * "yaco" is a CONFLICT without `force`: an install from a worktree would move the project there. */
function upsertRegistry(repoRoot: string, force: boolean, actions: string[], dryRun: boolean): void {
  const file = projectsRegistryPath();
  const change = (existing: Project[]) => withYacoEntry(existing, repoRoot, force);
  if (dryRun) {
    if (change(readProjectsToChange())) actions.push(`update registry ${file}`);
  } else if (updateProjects(change)) {
    actions.push(`updated registry ${file}`);
  }
}

/** Null when the list has one "yaco" entry at `repoRoot` already. */
function withYacoEntry(existing: Project[], repoRoot: string, force: boolean): Project[] | null {
  // Names of old versions.
  const filtered = existing.filter((p) => !["workflow", "multmux", "agent-config"].includes(p.name));
  const idx = filtered.findIndex((p) => p.name === "yaco");
  const target: Project = { name: "yaco", path: repoRoot };
  if (idx >= 0) {
    const currentPath = filtered[idx]!.path;
    const samePath = realpathOr(currentPath) === realpathOr(repoRoot);
    if (samePath && filtered.length === existing.length) {
      return null;
    }
    if (!samePath && !force) {
      throw new CliError(
        ErrCode.CONFLICT,
        `projects.json already registers "yaco" at ${currentPath}; refusing to rebind to ${repoRoot} (re-run with --force, or edit ${projectsRegistryPath()})`,
        { existingPath: currentPath, newPath: repoRoot, registryPath: projectsRegistryPath() },
      );
    }
    filtered[idx] = target;
  } else {
    filtered.unshift(target);
  }
  return filtered;
}

/** ~/.claude/skills is a real folder with one link for each skill, so that the skills of the user
 * can be in it too. A file or folder of the same name stays, also with `--force`. -> See:
 * `doc/main/cli/install.md` */
function installGlobalLinks(force: boolean, actions: string[], dryRun: boolean): void {
  const home = userHome();
  const skillsDir = PACKAGED_SKILLS_DIR;
  // Links to a folder that is not there would hide a broken package.
  if (!isDirectory(skillsDir)) {
    throw new CliError(
      ErrCode.ENV,
      `missing ${skillsDir} — this yaco-cli installation is incomplete (reinstall it)`,
    );
  }
  const claudeSkills = join(home, ".claude", "skills");
  ensureSkillsContainer(claudeSkills, force, actions, dryRun);
  for (const name of listSkillNames(skillsDir)) {
    plantSkillLink(name, join(claudeSkills, name), join(skillsDir, name), force, actions, dryRun);
  }
  removeDeadSkillLinks(claudeSkills, actions, dryRun);
  upsertSymlink(join(home, ".agents", "skills"), claudeSkills, force, actions, dryRun);
}

/** The package has these skills no more. */
function removeDeadSkillLinks(claudeSkills: string, actions: string[], dryRun: boolean): void {
  if (!isDirectory(claudeSkills)) return; // --dry-run on a new machine
  for (const name of readdirSync(claudeSkills)) {
    const link = join(claudeSkills, name);
    if (pathKind(link) !== "symlink" || existsSync(link)) continue;
    if (!isYacoSkillsDir(dirname(resolveLinkTarget(link, readlinkSync(link))))) continue;
    if (!dryRun) unlinkSync(link);
    actions.push(`remove skill ${name}: yaco has it no more`);
  }
}

/** Tells a link of an older install from one of the user. The folder names are no proof, because
 * a dotfiles repo can have the same ones: the checkout must be that of yaco. */
export const SKILLS_DIR_SHAPE = join("agent-config", "global", "skills");
export function isYacoSkillsDir(path: string): boolean {
  if (path === PACKAGED_SKILLS_DIR) return true;
  if (!path.endsWith(sep + SKILLS_DIR_SHAPE)) return false;
  return isYacoCheckout(path.slice(0, -(SKILLS_DIR_SHAPE.length + 1)));
}

/** A relative target starts at the folder of the link, not at the current one. */
export function resolveLinkTarget(linkPath: string, current: string): string {
  return current.startsWith("/") ? current : join(dirname(linkPath), current);
}

/** A link of the whole folder to skills of yaco is an old install, and becomes a real folder. A
 * link to another place is a CONFLICT without `force`. */
function ensureSkillsContainer(
  path: string,
  force: boolean,
  actions: string[],
  dryRun: boolean,
): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    if (dryRun) {
      actions.push(`create dir ${path}`);
      return;
    }
    mkdirSync(path, { recursive: true });
    actions.push(`create dir ${path}`);
    return;
  }
  if (st.isSymbolicLink()) {
    const current = readlinkSync(path);
    // A dangling link is of no use to anybody.
    const dangling = !existsSync(path);
    if (!dangling && !isYacoSkillsDir(resolveLinkTarget(path, current)) && !force) {
      throw new CliError(
        ErrCode.CONFLICT,
        `${path} already points at ${current}; refusing to retarget to a per-skill directory (re-run with --force, or --skip-links to leave it alone)`,
        { linkPath: path, currentTarget: current },
      );
    }
    if (dryRun) {
      actions.push(`migrate ${path}: whole-dir symlink → per-skill links`);
      return;
    }
    unlinkSync(path);
    mkdirSync(path, { recursive: true });
    actions.push(`migrate ${path}: whole-dir symlink → per-skill links`);
    return;
  }
  if (!st.isDirectory()) {
    throw new CliError(
      ErrCode.IO,
      `refusing to replace non-directory at ${path} (move it aside and re-run)`,
    );
  }
}

/** A file or folder of the user stays. A live link to another place changes only with `force`,
 * but one to skills of yaco is from an older install and always changes. */
function plantSkillLink(
  name: string,
  linkPath: string,
  target: string,
  force: boolean,
  actions: string[],
  dryRun: boolean,
): void {
  let st;
  try {
    st = lstatSync(linkPath);
  } catch {
    if (!dryRun) symlinkSync(target, linkPath);
    actions.push(`symlink skill ${name}`);
    return;
  }
  if (!st.isSymbolicLink()) {
    actions.push(`keep ${name}: existing user skill (not a yaco link)`);
    return;
  }
  const current = readlinkSync(linkPath);
  const resolved = resolveLinkTarget(linkPath, current);
  if (realpathOr(resolved) === realpathOr(target)) return;
  const dangling = !existsSync(linkPath);
  if (!dangling && !isYacoSkillsDir(dirname(resolved)) && !force) {
    actions.push(`skip ${name}: links to ${current} (user-managed; --force to retarget)`);
    return;
  }
  if (!dryRun) {
    unlinkSync(linkPath);
    symlinkSync(target, linkPath);
  }
  actions.push(`relink skill ${name}`);
}

/** Only `self` can run npm. The packages of a linked worktree are links into the main checkout,
 * so `npm install` there would change that one. A `.git` file is no proof (a submodule has one
 * too), and a git that fails gives `unknown`. */
type NodeModulesOwner = "self" | "linked-worktree" | "unknown";
function nodeModulesOwner(repoRoot: string): NodeModulesOwner {
  if (!existsSync(join(repoRoot, ".git"))) return "self";
  const r = spawnSync("git", ["rev-parse", "--git-dir", "--git-common-dir"], {
    cwd: repoRoot,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return "unknown";
  // Any other output must not count as `self`, which runs npm.
  const lines = r.stdout.trim().split("\n");
  if (lines.length !== 2 || !lines[0] || !lines[1]) return "unknown";
  return realpathOr(resolve(repoRoot, lines[0])) === realpathOr(resolve(repoRoot, lines[1]))
    ? "self"
    : "linked-worktree";
}

/** At the root, because only that links `packages/*`, such as `yaco-codex-transcribe`. Do not
 * declare that one in the app: `app/server/scripts/build.mjs` puts only what is not declared
 * into the bundle, and the package is never published. */
function installWorkspaceDeps(repoRoot: string, actions: string[], dryRun: boolean): void {
  if (!isYacoCheckout(repoRoot)) {
    actions.push(`skipped npm install: ${repoRoot} is not a yaco checkout`);
    return;
  }
  const owner = nodeModulesOwner(repoRoot);
  if (owner === "linked-worktree") {
    actions.push(
      `skipped npm install: ${repoRoot} is a linked worktree ` +
        `(run \`bash scripts/worktree-provision.sh\` from it instead)`,
    );
    return;
  }
  if (owner === "unknown") {
    actions.push(
      `skipped npm install: cannot read the git topology of ${repoRoot}, ` +
        `so whether its node_modules is a worktree mirror is unknown ` +
        `(\`git -C ${repoRoot} rev-parse --git-dir --git-common-dir\` says why)`,
    );
    return;
  }
  if (dryRun) {
    actions.push(`npm install in ${repoRoot}`);
    return;
  }
  const r = spawnSync("npm", ["install"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env },
  });
  if (r.status !== 0) {
    throw new CliError(ErrCode.IO, `npm install failed in ${repoRoot} (exit ${r.status})`);
  }
  actions.push(`npm install in ${repoRoot}`);
}

/** Fails when a check fails. `quiet` is for `--json`, where stderr must stay empty. */
async function runDoctor(
  repoRoot: string,
  actions: string[],
  dryRun: boolean,
  quiet: boolean,
): Promise<DoctorReport | undefined> {
  if (dryRun) {
    actions.push(`run yaco doctor`);
    return undefined;
  }
  const report = await runAllChecks(repoRoot);
  if (!quiet) {
    for (const c of report.checks) {
      process.stderr.write(`doctor: ${c.status.toUpperCase().padEnd(4)} ${c.name} — ${c.detail}\n`);
    }
  }
  if (report.summary.fail > 0) {
    throw new CliError(
      ErrCode.INVALID,
      `yaco doctor: ${report.summary.fail} check(s) failed (run \`yaco doctor\` for details)`,
      report,
    );
  }
  actions.push(`ran yaco doctor (${report.summary.pass} pass)`);
  return report;
}

export async function runInstall(opts: InstallOptions): Promise<InstallReport> {
  const repoRoot = resolveRepoRoot(opts.repoRoot);
  const binDir = resolveBinDir(opts.binDir);
  const yacoHome = getYacoHome();
  const actions: string[] = [];

  // Only a folder that the caller named. The default is a guess, and the hooks would get an old
  // `~/.local/bin/yaco` in place of the one on `PATH`.
  if (opts.binDir || process.env["YACO_BIN_DIR"]) process.env["YACO_BIN_DIR"] = binDir;

  installAgentWrapper(actions, opts.dryRun);

  if (!opts.skipHooks) {
    // Not `ensureHooks`, which would write the wrapper again.
    for (const provider of listProviders()) {
      const hooks = provider.hooks;
      if (!hooks) continue;
      const configPath = hooks.configPath();
      if (opts.dryRun) {
        actions.push(`merge ${configPath} hooks`);
      } else if (hooks.install()) {
        actions.push(`merged ${configPath} hooks`);
      } else {
        actions.push(`skipped ${configPath} hooks: the file is not a valid hook config`);
      }
    }
  }

  if (!opts.skipLinks) {
    installGlobalLinks(opts.force, actions, opts.dryRun);
  }

  // Of a very old install.
  removeLegacySymlink(join(binDir, "mt"), actions, opts.dryRun);
  removeLegacySymlink(join(binDir, "multmux"), actions, opts.dryRun);

  if (!opts.cliOnly) {
    installWorkspaceDeps(repoRoot, actions, opts.dryRun);
  }

  // Only the source repo of yaco has this entry; a user adds the own repos with `yaco project add`.
  if (!opts.noRegistry) {
    if (isYacoCheckout(repoRoot)) {
      upsertRegistry(repoRoot, opts.force, actions, opts.dryRun);
    } else {
      actions.push(`skipped registry: ${repoRoot} is not a yaco checkout (\`yaco project add\` registers your own repos)`);
    }
  }

  if (opts.dryRun && !opts.json) {
    // Not with `--json`: stderr must then stay empty.
    for (const a of actions) process.stderr.write(`plan: ${a}\n`);
  }

  let doctor: DoctorReport | undefined;
  if (!opts.skipDoctor) {
    // With `--json` the report is only in `data.doctor`.
    doctor = await runDoctor(repoRoot, actions, opts.dryRun, opts.json);
  }

  return { repoRoot, binDir, yacoHome, dryRun: opts.dryRun, actions, doctor };
}

export async function handleInstall(
  argv: string[],
  outer: { json: boolean },
): Promise<Result<unknown>> {
  if (argv.some((arg) => arg === "--help" || arg === "-h")) {
    return ok({ help: HELP });
  }
  const opts = parseOpts(argv);
  opts.json = opts.json || outer.json;
  const report = await runInstall(opts);
  return dual(opts.json, report, () => renderInstall(report));
}

function renderInstall(report: InstallReport): string {
  const verb = report.dryRun ? "would install" : "installed";
  const lines = [`${verb} yaco (repo: ${report.repoRoot})`];
  for (const a of report.actions) lines.push(`  ${a}`);
  if (report.doctor) {
    lines.push(`  doctor: ${report.doctor.summary.pass} pass, ${report.doctor.summary.fail} fail`);
  }
  return lines.join("\n") + "\n";
}
