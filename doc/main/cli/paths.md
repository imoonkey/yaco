# Path Resolvers (`yaco-cli/core/paths`)

The path resolvers under `cli/src/lib/core/paths/` are the single source of
truth for **where YACO state lives** — both the runtime root
(`${YACO_HOME:-~/.yaco}`) and the fixed per-project layout under
`<repo>/.yaco/`. Everything that needs a canonical YACO path
imports from this module (or from `yaco-cli/core/paths` over the workspace
exports map).

## Files

| File | Surface | Notes |
|------|---------|-------|
| `yaco-home.ts` | `getYacoHome`, `projectsFile`, `sessionsDir`, `runningDir`, `liveTextDir`, `promptsDir`, `asksDir`, `answersLog`, `originsDir`, `usageCacheFile`, `uiStateDir`, `shellSessionsDir`, `uploadsDir`, `schedulesFile`, `scheduleRunsDir`, `channelsDir`, `channelScopeDir`, `projectEventsFile`, `webPushFile`, `agentWrapperPath` | Runtime root + canonical helpers. `liveTextDir`, `promptsDir` and `usageCacheFile` are not in the barrel; CLI modules import them from this file |
| `project.ts` | `PLAN_DIR`, `TASKS_DIR`, `WORKTREES_DIR`, `resolveDocsDir(repoRoot)` | The fixed project layout (repo-relative constants) + the doc-folder probe |
| `project-registry.ts` | `readProjects`, `projectsRegistryPath`, `ensureYacoHome` | The read of `${YACO_HOME}/projects.json`. The writers are in `core/project/registry.ts` |
| `last-good.ts` | `lastGoodPath`, `lastGoodHint` | Where the copy of a file from before its last change is. `core/last-good.ts` writes it |
| `index.ts` | Re-exports the public surface | Import through this barrel. Published as `yaco-cli/core/paths`. It has no writer. -> See: [exports.md](exports.md) |

## Resolution rules

- `getYacoHome()` returns `process.env.YACO_HOME` **verbatim when non-empty**, otherwise `~/.yaco`. Empty string falls through to the default — tested by `yaco-home.test.ts`.
- **Fixed project layout, zero config.** Every YACO artifact inside a project lives under one hidden directory, so the host repo needs no committed yaco file. The three constants are repo-relative; callers resolve them with `join(repoRoot, CONST)`:

  | Constant | Value | Holds |
  |---|---|---|
  | `PLAN_DIR` | `.yaco/plan` | `tasks/` and one folder for each bundle — the plan tree (may be its own git repo, see [plan.md](plan.md)) |
  | `TASKS_DIR` | `.yaco/plan/tasks` | the recursive task store |
  | `WORKTREES_DIR` | `.yaco/worktrees` | `<slug>/` checkouts on `task/<slug>` (see [worktree.md](worktree.md)) |

  `plan` and `worktrees` are siblings, so a worktree never sits inside a plan repo.
- `resolveDocsDir(repoRoot)` returns the project's `docs/` folder, absolute (created by whichever skill first writes into it). A repo that already keeps a `doc/` **directory** resolves to that instead; a directory symlink counts, a regular file does not.
- Project identity lives only in `~/.yaco/projects.json`.
- `agentWrapperPath()` returns `${YACO_HOME}/agent-wrapper.sh`. `yaco install` and each `yaco agent start` write it from `scripts/agent-wrapper.sh` of the installed package. A package without that file is an `INTERNAL` error.
- `readProjects()` returns `[]` for a missing registry and normalizes on-disk
  `{id, path}` records to `{name, path}`.
- **Each change of the registry holds a lock** (`core/project/registry.ts`,
  `projects.json.lock.d`): it reads the whole list and writes it again, so without
  one the later of two changes would drop what the other one added. `add`,
  `remove`, `reorder`, `move` and `yaco install` go through it. The lock waits with a
  blocking sleep, so the app server changes the registry through the CLI.
- `addProject()` validates a URL-safe
  name (not bare `.`/`..`, no whitespace), an absolute existing directory, a
  unique name, and a unique canonical path (`resolve()` plus `realpath` when
  possible) before storing. The home directory itself is rejected (`INVALID`,
  `path must not be the home directory`): its `.yaco/` would sit on top of the
  runtime home. `removeProject()` removes by name only and throws
  `NOT_FOUND` when missing. `reorderProjects()` needs each name once (`INVALID`).

## Loader neutrality

The CLI has this module in its bundle. `app/server` loads the `.ts` source from a
checkout (`development` condition) and the emitted `dist` files from an installed
package. To keep parity:

- Use only `node:os`, `node:path`, `node:fs` (sync APIs are fine).
- No top-level await, no async I/O for path resolution — a loader that only
  strips types cannot rewrite either away.

## CLI surface (`yaco paths`)

```
yaco paths runtime [--json]                       # YACO_HOME + helpers under it
yaco paths project [--json] [--repo <path>]       # fixed .yaco/ layout + docs/, absolute
yaco project list|add|remove|reorder [--json]     # project registry surface
yaco project current [--json]                     # cwd → owning registered project
```

- `runtime` returns the seven runtime helpers keyed by name. Useful for shell scripts that need a path without sourcing TS.
- `project` resolves against `--repo` (defaults to cwd; in the plan folder, to the nearest project around it that has tasks, as for `yaco task get`, `list` and `validate`; a change without `--repo` uses only the tasks of the cwd itself, and is refused when it has none) and emits **absolute paths** `{ plan, tasks, worktrees, docs }` — the three layout constants joined to the repo plus `resolveDocsDir`. This mirrors `paths runtime`'s shape — a path resolver should always return paths a consumer can `cd` into without joining anything else.
- Failure contracts:
  - `--repo` with no value → `USAGE` (exit 2).
  - It follows the dispatcher's `--json` envelope: `{ok:false, error:{code, message}}` on stderr, stdout empty.
- `yaco project list --json` returns `{projects, projectsFile}`. `add` returns
  `{project, projectsFile, plan}` (`plan` is null when it made no plan repo), `remove` returns `{removed:true, project,
  projectsFile}` on success, `reorder <name>...` returns `{projects}`, and all use the shared registry validation
  above for `INVALID`, `CONFLICT`, and `NOT_FOUND` failures.
- `yaco project current` resolves the cwd back to its owning registered project
  via `findProjectForCwd` (`cli/src/lib/core/project/find-cwd.ts`): it
  canonicalizes the cwd and each registered path, then selects the **longest**
  registered path that is a prefix of (or equal to) the cwd — so when a parent
  dir and a nested child project are both registered, the child wins. Text mode
  prints `name  path`; `--json` returns `{project, projectsFile}`. A cwd outside
  every registered project is `NOT_FOUND` exit 1. This is the cwd→owner read
  with real value; there is no `project get` (a `{name, path}` record adds
  nothing over `list`).

End-to-end shape is locked in by `test/unit/core/paths/paths-cli.test.ts`.

## Consumers

- `app/server/src/lib/projects.ts` — `readProjects`; `app/server/src/index.ts` — `ensureYacoHome`
- `app/server/src/lib/constants.ts` — `sessionsDir`
- `app/server/src/lib/terminal.ts` — `shellSessionsDir`
- `app/server/src/lib/uploads.ts` — `uploadsDir`
- `app/server/src/lib/ui-state.ts` — `uiStateDir`
- `app/server/src/lib/web-push/index.ts` — `webPushFile`
- `app/server/src/lib/{eventsLog,project-watcher}.ts` — `projectEventsFile`, `projectsFile`
- `app/server/src/lib/project-watcher.ts` — `TASKS_DIR`, `WORKTREES_DIR`
- `app/server/src/lib/attention-runtime.ts` — `TASKS_DIR`
- `app/server/src/routes/sessions.ts` — `WORKTREES_DIR`
- `app/server/src/lib/channels/{auth,state}.ts`, `app/server/src/lib/{whatsapp/index,wechat/login-flow}.ts` — `channelScopeDir`
- `app/server/src/lib/channels/enabled.ts` — `channelsDir`
- `app/server/src/lib/colocatedRepos.ts` — `PLAN_DIR`

New consumers should always go through `yaco-cli/core/paths` rather than
duplicating the helpers.

## Related

- App-side overview: [`doc/main/app/backend/libs.md`](../app/backend/libs.md#path-resolvers-yaco-clicorepaths)
