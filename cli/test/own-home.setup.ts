/** Each test file has its own `YACO_HOME`, also for the commands that it starts: the guard of the
 *  real home does not see those. A test of the default home deletes it. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env["YACO_HOME"] = mkdtempSync(join(tmpdir(), "home-"));
