/** `yaco uninstall` — remove what `yaco install` put into the homes of the providers.
 *
 *  It finds each thing by the tests that install uses for its own earlier output, so what
 *  the user wrote stays. Without `--yes` it only lists. The package itself belongs to npm. */
import { existsSync, readdirSync, readlinkSync, realpathSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

import { removeCodexWarningSetting, removeYacoHooks } from "../lib/core/agent/lifecycle.ts";
import { listProviders } from "../lib/core/agent/providers/index.ts";
import { userHome } from "../lib/core/agent/providers/provider-home.ts";
import { CliError, ErrCode } from "../lib/core/errors.ts";
import { agentWrapperPath, getYacoHome } from "../lib/core/paths/index.ts";
import { dual } from "../lib/core/render.ts";
import { ok, type Result } from "../lib/core/result.ts";
import { CLI_PACKAGE_NAME, isYacoSkillsDir, pathKind, resolveLinkTarget, SKILLS_DIR_SHAPE } from "./install.ts";

const HELP = `yaco uninstall — remove what \`yaco install\` put into ~/.claude, ~/.codex and ~/.agents

Usage:
  yaco uninstall [--yes] [--state] [--json]

Without --yes it changes nothing and lists what it would remove: the hooks of yaco
and the links to its skills. Your own hooks, settings and skills stay.

Stop yaco-app first: each session that it or \`yaco agent start\` starts puts the
hooks back. Sessions that run now go on, but yaco no longer sees their state.

Options:
  --yes      Remove what the list shows
  --state    Also delete \${YACO_HOME} (~/.yaco): projects, schedules, saved logins, logs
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

/** Whether install made this link: it has the name of the skill of yaco that it points to. */
function isYacoSkillLink(link: string): boolean {
  if (pathKind(link) !== "symlink") return false;
  const target = resolveLinkTarget(link, readlinkSync(link));
  const dir = dirname(target);
  return basename(target) === basename(link) && (dir.endsWith(NPM_SKILLS_DIR) || isYacoSkillsDir(dir));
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
  const names = existsSync(skills) ? readdirSync(skills) : [];
  const ours = names.filter((name) => isYacoSkillLink(join(skills, name)));
  const steps: Step[] = ours.map((name) => {
    const link = join(skills, name);
    return { what: `the link ${link}`, run: () => unlinkSync(link) };
  });

  const linked = pathKind(agentsSkills) === "symlink"
    && resolveLinkTarget(agentsSkills, readlinkSync(agentsSkills)) === skills;
  if (names.length > ours.length) {
    if (linked) kept.push(`${agentsSkills}: other agents read your own skills in ${skills} through it`);
    return steps;
  }
  if (linked) steps.push({ what: `the link ${agentsSkills}`, run: () => unlinkSync(agentsSkills) });
  if (ours.length > 0 && pathKind(skills) === "other") {
    steps.push({ what: `the folder ${skills}, then empty`, run: () => rmdirSync(skills) });
  }
  return steps;
}

function stateStep(): Step {
  const home = getYacoHome();
  if (pathKind(home) !== "other" || !existsSync(agentWrapperPath())) {
    throw new CliError(ErrCode.INVALID, `${home} is not a state folder of yaco, nothing was changed`);
  }
  if (`${realpathSync(userHome())}${sep}`.startsWith(`${realpathSync(home)}${sep}`)) {
    throw new CliError(ErrCode.INVALID, `${home} contains your home folder, nothing was changed`);
  }
  return { what: `the state folder ${home} with all in it`, run: () => rmSync(home, { recursive: true }) };
}

export function runUninstall(opts: { yes: boolean; state: boolean }): UninstallReport {
  const kept: string[] = [];
  const steps = [...hookSteps(), ...skillSteps(kept)];
  if (opts.state) steps.push(stateStep());
  else if (existsSync(getYacoHome())) kept.push(`${getYacoHome()}: your projects, schedules and saved logins (--state deletes it)`);
  if (opts.yes) for (const step of steps) step.run();
  return { dryRun: !opts.yes, removed: steps.map((step) => step.what), kept };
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
