/** What starts git or gh is not exported: it blocks the thread and reads `process.cwd()`. -> See:
 * `doc/main/cli/exports.md` */

export { validateSlug } from "./slug.ts";
export { BASE_FILE, worktreePath, worktreeBranch } from "./convention.ts";
export { plantedRepositoryError } from "./planted-repository.ts";
