import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** By rename, so a reader that takes no lock never sees half a file, and with a flush, so a crash
 * of the machine leaves the old text or the new one. A symlink to an existing file and the mode of
 * that file stay. The folder must exist. */
export function replaceFile(path: string, body: string): void {
  const old = statSync(path, { throwIfNoEntry: false });
  const target = old ? realpathSync(path) : path;
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, body, { encoding: "utf-8", mode: old ? old.mode & 0o777 : 0o666, flush: true });
    if (old) chmodSync(tmp, old.mode & 0o777); // the umask cut the mode above
    renameSync(tmp, target);
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw e;
  }
}

/** By rename, and only the user can read it. Of two writers in one process, only one at a time. */
export function writePrivateJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}
