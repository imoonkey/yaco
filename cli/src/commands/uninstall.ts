/** `yaco uninstall` — remove what `yaco install` put into the homes of the providers.
 *
 *  It finds each thing by the tests that install uses for its own earlier output, so what
 *  the user wrote stays. Without `--yes` it only lists. The package itself belongs to npm. */
import { existsSync, readdirSync, readlinkSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import { removeCodexWarningSetting, removeYacoHooks } from "../lib/core/agent/lifecycle.ts";
import { listProviders } from "../lib/core/agent/providers/index.ts";
import { userHome } from "../lib/core/agent/providers/provider-home.ts";
import { CliError, ErrCode } from "../lib/core/errors.ts";
import { getYacoHome } from "../lib/core/paths/index.ts";
import { dual } from "../lib/core/render.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { CLI_PACKAGE_NAME, isYacoSkillsDir, pathKind, realpathOr, resolveLinkTarget, SKILLS_DIR_SHAPE } from "./install.ts";

const HELP = `yaco uninstall — remove what \`yaco install\` put into ~/.claude, ~/.codex and ~/.agents

Usage:
  yaco uninstall [--yes] [--state] [--json]

Without --yes it changes nothing and lists what it would remove: the hooks of yaco
and the links to its skills. Your own hooks, settings and skills stay.

Stop yaco-app first: each session that it or \`yaco agent start\` starts puts the
hooks back. Sessions that run now go on, but yaco no longer sees their state.

Options:
  --yes      Remove what the list shows
  --state    Also delete ~/.yaco: projects, schedules, saved logins, logs
  --json     Emit the {ok,data}/{ok,error} envelope
  --help     Show this help
`;

export interface UninstallReport {
  dryRun: boolean;
  removed: string[];
  kept: string[];
}

/** One thing to remove. `run` is called only with `--yes`. */
interface Step {
  what: string;
  run: () => void;
}

/** Links of an npm install in any prefix, also when that package is gone. */
const NPM_SKILLS_DIR = join(sep, "node_modules", CLI_PACKAGE_NAME, SKILLS_DIR_SHAPE);

const isYacoDir = (dir: string): boolean => dir.endsWith(NPM_SKILLS_DIR) || isYacoSkillsDir(dir);

/** The path that the link `path` names, or null when it is no link. */
function linkTarget(path: string): string | null {
  return pathKind(path) === "symlink" ? resolveLinkTarget(path, readlinkSync(path)) : null;
}

/** Whether install made this link: it has the name of the skill of yaco that it points to. */
function isYacoSkillLink(link: string): boolean {
  const target = linkTarget(link);
  return target !== null && basename(target) === basename(link) && isYacoDir(dirname(target));
}

function hookSteps(): Step[] {
  const steps: Step[] = [];
  for (const { hooks } of listProviders()) {
    if (!hooks) continue;
    const path = hooks.configPath();
    if (removeYacoHooks(path, true)) {
      steps.push({ what: `the yaco hooks in ${path}`, run: () => void removeYacoHooks(path, false) });
    }
  }
  const codexConfig = join(userHome(), ".codex", "config.toml");
  if (removeCodexWarningSetting(codexConfig, true)) {
    steps.push({
      what: `the first line of ${codexConfig} (suppress_unstable_features_warning)`,
      run: () => void removeCodexWarningSetting(codexConfig, false),
    });
  }
  return steps;
}

function skillSteps(kept: string[]): Step[] {
  const skills = join(userHome(), ".claude", "skills");
  const agentsSkills = join(userHome(), ".agents", "skills");
  const unlink = (link: string): Step => ({ what: `the link ${link}`, run: () => unlinkSync(link) });
  const agentsTarget = linkTarget(agentsSkills);
  const agentsLink = agentsTarget && (agentsTarget === skills || (pathKind(skills) === "other" && realpathOr(agentsTarget) === realpathOr(skills)))
    ? [unlink(agentsSkills)] : [];

  const skillsTarget = linkTarget(skills);
  if (skillsTarget && isYacoDir(skillsTarget)) return [unlink(skills), ...agentsLink]; // An old install.

  const names = existsSync(skills) ? readdirSync(skills) : [];
  const [ours, others] = [true, false].map((mine) => names.filter((name) => isYacoSkillLink(join(skills, name)) === mine)) as [string[], string[]];
  const steps = ours.map((name) => unlink(join(skills, name)));
  for (const link of others.map((name) => join(skills, name))) {
    const target = linkTarget(link);
    if (target?.endsWith(join(sep, SKILLS_DIR_SHAPE, basename(link)))) kept.push(`${link}: it points to ${target}, which is not a yaco checkout`);
  }
  if (others.some((name) => !name.startsWith("."))) {
    if (agentsLink.length > 0) kept.push(`${agentsSkills}: other agents read your own skills in ${skills} through it`);
    return steps;
  }
  steps.push(...agentsLink);
  if (ours.length > 0 && others.length === 0 && skillsTarget === null) {
    steps.push({ what: `the folder ${skills}, then empty`, run: () => rmdirSync(skills) });
  }
  return steps;
}

/** The state folder is deleted only at its default place, and the list names what is in it. `YACO_HOME` can name a folder that also has files of the user. */
function stateSteps(wanted: boolean, kept: string[]): Step[] {
  const home = getYacoHome();
  if (pathKind(home) === "missing") return [];
  if (!wanted) kept.push(`${home}: your projects, schedules and saved logins (--state deletes it)`);
  else if (resolve(home) !== join(userHome(), ".yaco")) kept.push(`${home}: --state deletes only ~/.yaco; look at this folder and delete it yourself`);
  else if (pathKind(resolve(home)) === "symlink") kept.push(`${home}: it is a link; delete it and its target yourself`);
  else return [{ what: `the state folder ${home} with all in it: ${readdirSync(home).sort().join(", ")}`, run: () => rmSync(home, { recursive: true }) }];
  return [];
}

/** Do each step, also after one that fails: a second run can then do the rest. */
function runSteps(steps: Step[]): { removed: string[]; failed: string[] } {
  const removed: string[] = [];
  const failed: string[] = [];
  for (const { what, run } of steps) {
    try {
      run();
      removed.push(what);
    } catch (e) {
      failed.push(`${what}: ${(e as Error).message}`);
    }
  }
  return { removed, failed };
}

export function runUninstall(opts: { yes: boolean; state: boolean }): UninstallReport {
  const kept: string[] = [];
  const steps = [...hookSteps(), ...skillSteps(kept), ...stateSteps(opts.state, kept)];
  if (!opts.yes) return { dryRun: true, removed: steps.map((step) => step.what), kept };
  const { removed, failed } = runSteps(steps);
  if (failed.length > 0) {
    const done = removed.map((what) => `removed ${what}`);
    throw new CliError(ErrCode.IO, ["cannot remove all; run it again after the repair", ...done, ...failed.map((what) => `failed: ${what}`), ...kept.map((what) => `keep ${what}`)].join("\n  "), { removed, failed, kept });
  }
  return { dryRun: false, removed, kept };
}

function renderUninstall({ dryRun, removed, kept }: UninstallReport): string {
  const lines = [
    ...removed.map((what) => `${dryRun ? "would remove" : "removed"} ${what}`),
    ...kept.map((what) => `keep ${what}`),
  ];
  if (removed.length === 0) lines.push("nothing to remove");
  else if (dryRun) lines.push("Nothing was changed. Run it again with --yes to remove these.");
  if (removed.length === 0 || !dryRun) lines.push("Remove the programs with: npm uninstall -g yaco-cli yaco-app");
  return lines.join("\n") + "\n";
}

export function handleUninstall(argv: string[], outer: { json: boolean }): Result<unknown> {
  if (argv.some((arg) => arg === "--help" || arg === "-h")) return ok({ help: HELP });
  const unknown = argv.find((arg) => !["--yes", "--state", "--json"].includes(arg));
  if (unknown) throw new CliError(ErrCode.USAGE, `unknown uninstall argument: ${unknown}`);
  const report = runUninstall({ yes: argv.includes("--yes"), state: argv.includes("--state") });
  return dual(outer.json || argv.includes("--json"), report, () => renderUninstall(report));
}
