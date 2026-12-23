/** What a message to a provider's TUI can name: its skills, a few safe commands, and
 *  the prefix of a skill and of a file. A client draws its pickers from this data and
 *  knows no provider.
 *
 *  The roots are those that the installed versions load. Everything is read at call
 *  time, from the working directory of the session.
 *  -> See: `doc/main/cli/providers.md#composer`. */

import type { Dirent } from "node:fs";
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { userHome } from "./provider-home.ts";

export interface ComposerEntry {
  /** Without the prefix. */
  name: string;
  description: string;
}

export interface Composer {
  /** What a skill starts with in a message. */
  skillPrefix: "/" | "$";
  /** What a file path starts with in a message. */
  filePrefix: "@" | "";
  /** They start with `/`, and only at the start of a message. */
  commands: readonly ComposerEntry[];
  skills: readonly ComposerEntry[];
}

/** One folder of skills. */
interface SkillRoot {
  path: string;
  /** How many folders deep a `SKILL.md` can be. */
  depth: number;
  /** The plugin that the skills belong to. */
  namespace?: string;
  /** Each `.md` file is an entry, and its sub-folders are part of the name. */
  commandFiles?: true;
}

interface ComposerRules extends Omit<Composer, "skills"> {
  /** In the order of precedence: of two skills with one name, the first is kept. */
  roots(cwd: string): Promise<SkillRoot[]>;
  /** The name that the provider takes, or null when the user cannot call it.
   *  `place` is the name from its place in the root. */
  nameOf(front: Map<string, string>, place: string): string | null;
  /** Names that the user turned off. */
  hidden(cwd: string): Promise<Set<string>>;
}

type Json = any;

/** A row shows less. Some descriptions are a page long. */
const DESCRIPTION_MAX = 200;

// -- Files --

/** Null when it is not there, or cannot be read: the provider then loads nothing too. */
async function readText(path: string): Promise<string | null> {
  return readFile(path, "utf-8").catch(() => null);
}

/** `{}` for a file that is not there or does not parse. */
async function readConfig(path: string, parse: (text: string) => Json = JSON.parse): Promise<Json> {
  const text = await readText(path);
  if (text === null) return {};
  try {
    return parse(text) ?? {};
  } catch {
    return {};
  }
}

async function listDir(path: string): Promise<Dirent[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => !entry.name.startsWith("."));
}

async function isDirectory(path: string, entry: Dirent): Promise<boolean> {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  return stat(path).then((info) => info.isDirectory(), () => false);
}

const ancestors = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...ancestors(dirname(dir))]);

/** The folders from `cwd` up to the root of its repository, or only `cwd` outside one. */
async function projectDirs(cwd: string): Promise<string[]> {
  const dirs = ancestors(cwd);
  const isRoot = await Promise.all(dirs.map((dir) => access(join(dir, ".git")).then(() => true, () => false)));
  return dirs.slice(0, Math.max(isRoot.indexOf(true), 0) + 1);
}

// -- Entries --

/** The top-level keys of the front matter. A value can go on over indented lines. */
export function readFrontMatter(text: string): Map<string, string> {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const values = new Map<string, string>();
  let key: string | undefined;
  for (const line of block.split(/\r?\n/)) {
    const start = /^([\w-]+):\s*(.*)$/.exec(line);
    if (start) {
      key = start[1]!;
      values.set(key, start[2]!.replace(/^[>|][+-]?\d?$/, ""));
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      values.set(key, `${values.get(key)} ${line.trim()}`);
    }
  }
  for (const [name, value] of values) values.set(name, unquote(value.trim()));
  return values;
}

function unquote(value: string): string {
  if (/^".*"$/.test(value)) return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  return /^'.*'$/.test(value) ? value.slice(1, -1).replaceAll("''", "'") : value;
}

interface Found {
  file: string;
  /** From its place in the root. */
  name: string;
}

async function findCommands(dir: string, prefix: string, depth: number): Promise<Found[]> {
  const found = await Promise.all((await listDir(dir)).map(async (entry): Promise<Found[]> => {
    const path = join(dir, entry.name);
    if (await isDirectory(path, entry)) {
      return depth > 0 ? findCommands(path, `${prefix}${entry.name}:`, depth - 1) : [];
    }
    return entry.name.endsWith(".md") ? [{ file: path, name: prefix + entry.name.slice(0, -3) }] : [];
  }));
  return found.flat();
}

/** Depth also ends a link that leads back into its own folder. */
async function findSkills(dir: string, depth: number): Promise<Found[]> {
  const found = await Promise.all((await listDir(dir)).map(async (entry): Promise<Found[]> => {
    const path = join(dir, entry.name);
    if (entry.name === "SKILL.md") return [{ file: path, name: basename(dir) }];
    return depth > 0 && await isDirectory(path, entry) ? findSkills(path, depth - 1) : [];
  }));
  return found.flat();
}

async function readRoot(root: SkillRoot, nameOf: ComposerRules["nameOf"]): Promise<(ComposerEntry & { file: string })[]> {
  const found = root.commandFiles
    ? await findCommands(root.path, "", root.depth)
    : await findSkills(root.path, root.depth);
  const entries = await Promise.all(found.map(async ({ file, name }) => {
    const text = await readText(file);
    if (text === null) return [];
    const front = readFrontMatter(text);
    const own = nameOf(front, name);
    if (own === null) return [];
    return [{
      name: root.namespace ? `${root.namespace}:${own}` : own,
      description: (front.get("description") ?? "").slice(0, DESCRIPTION_MAX),
      file: await realpath(file).catch(() => file),
    }];
  }));
  return entries.flat();
}

// -- Claude --

const NESTED_DEPTH = 6;

function claudeRoots(dir: string, namespace?: string): SkillRoot[] {
  return [
    { path: join(dir, "skills"), depth: 1, namespace },
    { path: join(dir, "commands"), depth: NESTED_DEPTH, namespace, commandFiles: true },
  ];
}

/** One key of the settings, a later file over an earlier one. */
async function claudeSetting(cwd: string, key: string): Promise<Record<string, unknown>> {
  const project = (await projectDirs(cwd)).at(-1)!;
  const files = await Promise.all([
    join(userHome(), ".claude", "settings.json"),
    join(project, ".claude", "settings.json"),
    join(project, ".claude", "settings.local.json"),
  ].map((path) => readConfig(path)));
  return Object.assign({}, ...files.map((settings) => settings[key]));
}

async function claudePluginRoots(cwd: string): Promise<SkillRoot[]> {
  const [enabled, installed] = await Promise.all([
    claudeSetting(cwd, "enabledPlugins"),
    readConfig(join(userHome(), ".claude", "plugins", "installed_plugins.json")),
  ]);
  const inProject = new Set(await projectDirs(cwd));
  return Object.entries<Json>(installed.plugins ?? {}).flatMap(([id, installs]) => {
    if (enabled[id] !== true || !Array.isArray(installs)) return [];
    const install = installs.find((one: Json) => !one.projectPath || inProject.has(one.projectPath));
    return install?.installPath ? claudeRoots(install.installPath, id.split("@")[0]) : [];
  });
}

// -- Codex --

const CODEX_REMOTE_MARKETPLACE = "openai-curated-remote";

async function codexPluginRoots(): Promise<SkillRoot[]> {
  const cache = join(userHome(), ".codex", "plugins", "cache");
  const config = await readConfig(join(userHome(), ".codex", "config.toml"), parseToml);
  const marketplaces = (await listDir(cache)).map((entry) => entry.name);
  // Codex installs the remote ones without a word in the config, and drops the local
  // copies of the same catalog when it has them.
  const loaded = marketplaces.includes(CODEX_REMOTE_MARKETPLACE)
    ? marketplaces.filter((name) => name !== "openai-curated")
    : marketplaces;
  const roots = await Promise.all(loaded.map(async (marketplace) => {
    const plugins = await listDir(join(cache, marketplace));
    return Promise.all(plugins.map(async ({ name }): Promise<SkillRoot[]> => {
      const enabled = config.plugins?.[`${name}@${marketplace}`]?.enabled ?? marketplace === CODEX_REMOTE_MARKETPLACE;
      if (!enabled) return [];
      const versions = (await listDir(join(cache, marketplace, name))).map((entry) => entry.name);
      const newest = versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
      return newest ? [{ path: join(cache, marketplace, name, newest, "skills"), depth: NESTED_DEPTH, namespace: name }] : [];
    }));
  }));
  return roots.flat(2);
}

// -- Providers --

/** A Map keeps membership to listed ids only. `test/unit/composer.test.ts` fails
 *  closed when a registered provider is missing here. */
const COMPOSER_RULES = new Map<string, ComposerRules>([
  ["claude", {
    skillPrefix: "/",
    filePrefix: "@",
    commands: [
      { name: "compact", description: "Summarize the conversation to free context" },
      { name: "clear", description: "Start a new conversation with an empty context" },
      { name: "context", description: "Show what fills the context" },
    ],
    nameOf: (front, place) => (front.get("user-invocable") === "false" ? null : place),
    roots: async (cwd) => [
      ...claudeRoots(join(userHome(), ".claude")),
      ...(await projectDirs(cwd)).flatMap((dir) => claudeRoots(join(dir, ".claude"))),
      ...await claudePluginRoots(cwd),
    ],
    hidden: async (cwd) => {
      const overrides = await claudeSetting(cwd, "skillOverrides");
      return new Set(Object.keys(overrides).filter((name) => overrides[name] === "off"));
    },
  }],
  ["codex", {
    skillPrefix: "$",
    // Its own file popup puts the plain path into the message.
    filePrefix: "",
    // `/status` and others open a panel, which takes the keys of the next message.
    commands: [
      { name: "compact", description: "Summarize the conversation to free context" },
      { name: "clear", description: "Start a new conversation with an empty context" },
    ],
    nameOf: (front, place) => front.get("name") || place,
    roots: async (cwd) => {
      const home = userHome();
      const paths = [
        ...(await projectDirs(cwd)).flatMap((dir) => [join(dir, ".agents", "skills"), join(dir, ".codex", "skills")]),
        join(home, ".codex", "skills"),
        join(home, ".agents", "skills"),
        join(home, ".codex", "skills", ".system"),
      ];
      return [...paths.map((path) => ({ path, depth: NESTED_DEPTH })), ...await codexPluginRoots()];
    },
    hidden: async () => new Set(),
  }],
]);

/** Null for a provider that has no composer. */
export async function readComposer(providerId: string, cwd: string): Promise<Composer | null> {
  const rules = COMPOSER_RULES.get(providerId);
  if (!rules) return null;
  const [roots, hidden] = await Promise.all([rules.roots(cwd), rules.hidden(cwd)]);
  const found = (await Promise.all(roots.map((root) => readRoot(root, rules.nameOf)))).flat();

  const files = new Set<string>();
  // A provider keeps its own command when a skill has the same name and prefix.
  const names = new Set(rules.skillPrefix === "/" ? rules.commands.map((command) => command.name) : []);
  const skills = found.filter(({ name, file }) => {
    if (hidden.has(name) || /\s/.test(name) || names.has(name) || files.has(file)) return false;
    names.add(name);
    files.add(file);
    return true;
  });
  return {
    skillPrefix: rules.skillPrefix,
    filePrefix: rules.filePrefix,
    commands: rules.commands,
    skills: skills
      .map(({ name, description }) => ({ name, description }))
      .sort((a, b) => a.name.localeCompare(b.name, "en")),
  };
}
