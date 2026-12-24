#!/usr/bin/env node
/** The `yaco` executable: a version guard in front of the command bundle.
 *
 *  Everything the CLI does lives in `../dist/yaco.mjs`. This file exists only
 *  so the floor check runs *before* that bundle is parsed — the bundle targets
 *  Node 24 and uses `node:sqlite`, so on an older Node it fails with a syntax
 *  or missing-builtin error instead of saying which Node it wants. A static
 *  import would hoist and defeat that; the dynamic one is the guard. The
 *  comparator's own import is static and safe: `./node-floor.mjs` has no
 *  dependencies and no syntax an old Node cannot parse.
 *
 *  Providers start this command at each event of an agent, so `agent hook-event` has a
 *  bundle of its own, with only what an event needs. A built-in module comes from
 *  `getBuiltinModule`: an `import` of `node:fs` also loads its streams.
 *
 *  It also keeps the compiled bundles in `$YACO_HOME/cache/compile`. A cache that cannot be
 *  read or written only costs the compile, and a machine without a YACO home gets none.
 *
 *  Exit 3 is the CLI's own ENV code (`lib/core/errors.ts#exitCodeFor`), spelled
 *  literally because this file must stay this small.
 */
import { MINIMUM_NODE, belowNodeFloor } from "./node-floor.mjs";

if (belowNodeFloor(process.versions.node)) {
  process.stderr.write(
    `yaco requires Node >=${MINIMUM_NODE}, found ${process.versions.node}\n`,
  );
  process.exit(3);
}

const { existsSync } = process.getBuiltinModule("node:fs");
const { homedir } = process.getBuiltinModule("node:os");
const { join } = process.getBuiltinModule("node:path");
const { createRequire, enableCompileCache } = process.getBuiltinModule("node:module");

const yacoHome = process.env.YACO_HOME || join(homedir(), ".yaco");
if (existsSync(yacoHome)) enableCompileCache(join(yacoHome, "cache", "compile"));

const [area, action, ...rest] = process.argv.slice(2);
if (area === "agent" && action === "hook-event") {
  await createRequire(import.meta.url)("../dist/hook.cjs").runHook(rest);
} else {
  const { main } = await import("../dist/yaco.mjs");
  await main();
}
