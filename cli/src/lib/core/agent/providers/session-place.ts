/** The folder where an agent works, and the git branch there. The branch comes from the
 *  files of git: it is read with each page of a chat, and must not start a process. */

import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface SessionPlace {
  /** Absolute. */
  path: string;
  /** A short commit when no branch is checked out, null outside of a repository. */
  branch: string | null;
}

const SHORT_COMMIT = 7;

const orNull = (error: unknown): null => {
  const { code } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return null;
  throw error;
};

/** The git folder of the checkout that `path` is in. A linked worktree or a submodule has a
 *  file `.git` that names it. */
async function gitDir(path: string): Promise<string | null> {
  const git = join(path, ".git");
  const stats = await stat(git).catch(orNull);
  if (stats?.isDirectory()) return git;
  if (stats?.isFile()) {
    const target = /^gitdir: (.+)$/m.exec(await readFile(git, "utf-8"))?.[1];
    return target ? resolve(path, target) : null;
  }
  const parent = dirname(path);
  return parent === path ? null : gitDir(parent);
}

async function branchOf(path: string): Promise<string | null> {
  // The parents of a folder that is gone can be another checkout.
  if (!(await stat(path).catch(orNull))) return null;
  const dir = await gitDir(path);
  const head = dir && (await readFile(join(dir, "HEAD"), "utf-8").catch(orNull));
  if (!head) return null;
  const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1];
  // With the reftable format, `HEAD` only says that the name is elsewhere.
  if (branch) return branch === ".invalid" ? null : branch;
  return /^[0-9a-f]{40,}$/m.exec(head)?.[0].slice(0, SHORT_COMMIT) ?? null;
}

/** A branch that cannot be read is not known: it must not hold back the page. */
export async function readPlace(path: string): Promise<SessionPlace> {
  return { path, branch: await branchOf(path).catch(() => null) };
}
