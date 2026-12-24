import { chmodSync, existsSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";

/** Write `path` by rename, so a reader that takes no lock never sees half a file.
 *  A symlink to an existing file and the mode of that file stay. The folder must exist. */
export function replaceFile(path: string, body: string): void {
  const old = statSync(path, { throwIfNoEntry: false });
  const target = old ? realpathSync(path) : path;
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, body, { encoding: "utf-8", mode: old ? old.mode & 0o777 : 0o666 });
    if (old) chmodSync(tmp, old.mode & 0o777); // the umask cut the mode above
    renameSync(tmp, target);
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw e;
  }
}
