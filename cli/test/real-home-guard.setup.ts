/** A unit test fails when it writes to the agent homes of the user: `~/.yaco`, `~/.claude`,
 *  `~/.claude.json` and `~/.codex`. The unit suites of `cli` and `app/server` both use it.
 *
 *  The write throws before it happens. The test also fails when its subject catches that
 *  error. Not guarded: a child process, SQLite, and a path through a symlink.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { userInfo } from "node:os";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach } from "vitest";

/** The arguments that a function writes to. `open` writes only with some flags. */
const WRITERS: Record<string, number[]> = {
  appendFile: [0], chmod: [0], chown: [0], copyFile: [1], cp: [1], link: [1], mkdir: [0], mkdtemp: [0], open: [0],
  rename: [0, 1], rm: [0], rmdir: [0], symlink: [1], truncate: [0], unlink: [0], utimes: [0], writeFile: [0],
};
const { O_WRONLY, O_RDWR, O_CREAT } = fs.constants;
const AGENT_HOME = /^\.((claude|codex|yaco)(\/|$)|claude\.json)/;
// Not `homedir()`: that one follows the HOME that a test sets.
const HOME = userInfo().homedir;

const violations: Error[] = [];

/** Forget the violations so far, and return them. */
export const takeViolations = (): Error[] => violations.splice(0);

function assertAllowed(name: string, target: unknown): void {
  if (typeof target !== "string" && !(target instanceof URL) && !Buffer.isBuffer(target)) return;
  const path = resolve(target instanceof URL ? fileURLToPath(target) : target.toString());
  if (!AGENT_HOME.test(relative(HOME, path))) return;
  const error = new Error(`fs.${name}(${path}) writes to a real agent home: give the test its own HOME or YACO_HOME`);
  violations.push(error);
  throw error;
}

const opensToRead = (flags: unknown = "r"): boolean =>
  typeof flags === "number" ? (flags & (O_WRONLY | O_RDWR | O_CREAT)) === 0 : !/[wa+]/.test(String(flags));

function guard(api: object, name: string, positions: number[]): void {
  const original = Reflect.get(api, name) as (...args: unknown[]) => unknown;
  const check = (args: unknown[]): void => {
    if (name.startsWith("open") && opensToRead(typeof args[1] === "function" ? undefined : args[1])) return;
    for (const position of positions) assertAllowed(name, args[position]);
  };
  Reflect.set(api, name, api === fs.promises
    ? async (...args: unknown[]) => { check(args); return original.apply(api, args); }
    : (...args: unknown[]) => { check(args); return original.apply(api, args); });
}

for (const [name, positions] of Object.entries(WRITERS)) {
  guard(fs, name, positions);
  guard(fs, `${name}Sync`, positions);
  guard(fs.promises, name, positions);
}
syncBuiltinESMExports();

function failOnViolation(): void {
  const [first] = takeViolations();
  if (first) throw first;
}
afterEach(failOnViolation);
afterAll(failOnViolation);
