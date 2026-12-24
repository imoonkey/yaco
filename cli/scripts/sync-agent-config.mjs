/** Mirror `agent-config/global/` into the package, so the skills ship in the tarball.
 *
 *  `yaco install` plants one `~/.claude/skills/<name>` symlink per shipped skill and
 *  the manifest is that directory's listing, so an `npm i -g yaco-cli` with no
 *  skills inside it delivers a CLI and none of the behaviour the CLI exists to drive.
 *  npm cannot pack a path outside the package directory, so the tree is copied in.
 *
 *  A checked-in `cli/agent-config -> ../agent-config` symlink would have avoided the
 *  copy, and was rejected: `npm pack` drops a symlinked directory from the tarball
 *  without a word, which ships exactly the broken package this file prevents.
 *
 *  A skill deleted upstream is removed, so it cannot survive in the package as a stale
 *  link target. An equal file is not written again: each test run calls this script, also
 *  while another run in the same checkout reads the mirror.
 */
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = join(CLI_DIR, "..", "agent-config", "global");
const DESTINATION = join(CLI_DIR, "agent-config", "global");

/** True, false, or undefined when there is nothing. */
const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory();
const isEqual = (a, b) =>
  isFolder(b) === false && statSync(a).mode === statSync(b).mode && readFileSync(a).equals(readFileSync(b));

if (existsSync(DESTINATION)) {
  for (const name of readdirSync(DESTINATION, { recursive: true })) {
    const old = join(DESTINATION, name);
    if (isFolder(join(SOURCE, name)) !== isFolder(old)) rmSync(old, { recursive: true, force: true });
  }
}
for (const name of readdirSync(SOURCE, { recursive: true })) {
  const from = join(SOURCE, name);
  if (isFolder(from) === false && !isEqual(from, join(DESTINATION, name))) cpSync(from, join(DESTINATION, name));
}

process.stdout.write(`synced ${SOURCE} -> ${DESTINATION}\n`);
