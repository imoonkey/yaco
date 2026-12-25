# Install Subcommand

> Last updated: 2026-08-12 (the agent wrapper has one writer and is replaced by rename, never rewritten in place — live sessions are executing it. Prior — the app install runs at the workspace root)

The `install` area owns the canonical, idempotent yaco install. Two-stage
bootstrap by design: **the package lands, then it configures the machine.**
Landing it is `npm install -g yaco-cli` or `tools/install.sh`, which packs and
installs that same tarball; configuring is `yaco install`, and **it needs no
checkout** — everything it plants comes out of the installed package.

1. **`tools/install.sh`** is the entry point for a clone, and the recovery path
   for a missing / broken yaco binary. It requires `node` and `npm`,
   rejects a Node below `engines.node` before building anything, resolves
   `REPO_ROOT` and `BIN_DIR`, packs `yaco-cli` into a tarball, installs that
   tarball with `npm install --global --prefix <dirname $BIN_DIR>`, then
   `exec env YACO_REPO_ROOT=$REPO YACO_BIN_DIR=$BIN_DIR "$BIN_DIR/yaco" install
   "$@"`. The exec is absolute-path — `grep -E '^[[:space:]]*yaco install'
   tools/install.sh` returns no matches.

   **It installs the tarball, never a link into the checkout.** What lands on
   `$PATH` is byte-for-byte what an `npm install -g yaco-cli` delivers, so a
   packaging mistake fails in the bootstrap rather than on a user's machine.

   **An installed package is replaced with no moment without `yaco`.** Hooks of
   live sessions call `$BIN_DIR/yaco` at any time. npm installs the tarball
   into `<prefix>/lib/.yaco-cli-<time>-<pid>`, and that copy must answer
   `--version` and load the hook bundle before anything changes. Then the
   `yaco` link points to the copy while the package folder is replaced, and
   points back after it. Each step is one rename; on macOS a call at the exact
   moment of a rename of the link can still fail. The end state is the one that
   `npm install --global` writes, so `npm ls`, `npm uninstall` and a later `npm
   install` work as usual. A run that fails or is killed leaves a working
   `yaco`, and the link can still point to the copy; the next run of the script
   repairs that and removes the folder. Until then, do not use npm on the
   package: run the script again first. A second run at the same time stops
   with exit 1. When `$BIN_DIR/yaco` is absent or is not from this package, npm
   installs directly, and refuses to overwrite a `yaco` that is not its own. A
   direct `npm install -g yaco-cli` still has the short gap of npm.

   **`$YACO_BIN_DIR` must end in `/bin`** (exit 2 otherwise). `npm --global`
   writes executables to `<prefix>/bin` and nowhere else, so any other layout
   would install somewhere the caller did not ask for — and the hook command
   would then name a yaco that is not the one just installed.

2. **`yaco install`** (this command, `cli/src/commands/install.ts`) does the
   rest: writes `${YACO_HOME}/agent-wrapper.sh`, merges yaco-owned entries
   into `~/.claude/settings.json` + `~/.codex/hooks.json` (preserving
   unrelated user entries, dropping legacy `bash ".../hook-v2.sh"` shell-hook
   groups left by pre-yaco installs), plants per-skill symlinks into the real
   directory `~/.claude/skills` (and `~/.agents/skills` → `~/.claude/skills`),
   removes legacy `$BIN_DIR/{mt, multmux}` symlinks, runs the workspace
   `npm install`, upserts `{id:"yaco", path: repoRoot}` into
   `${YACO_HOME}/projects.json`, then runs `yaco doctor`.

Idempotent: re-running `yaco install` is a no-op (snapshot diff is empty).

## What a checkout is still for

Two steps need a repo, and both are skipped when there is none — the rest of the
install is identical either way:

| Step | Without a checkout |
|---|---|
| `npm install` at the workspace root | skipped — `isYacoCheckout` is false, and a package user's app carries its own dependencies. See [The app install runs at the workspace root](#the-app-install-runs-at-the-workspace-root) |
| upsert `{id:"yaco", path: repoRoot}` | reported as a `skipped registry:` action. The entry names *the yaco repo itself*; a package user has no such repo and registers their own with `yaco project add` |

`isYacoCheckout(repoRoot)` decides, and it asks for **repository identity**, not
a directory layout: `<repoRoot>/cli/package.json` must declare `yaco-cli`. The
layout marker it replaced (`agent-config/global/skills` being present) answers
yes for anyone's dotfiles or agent-configuration repo, which would then be
registered under a reserved name it does not own — and the real checkout would
need `--force` to take it back.

Doctor follows: `registry` and `task-graph` **skip** rather than fail when there
is nothing to check, which is what keeps a package user's first command at
exit 0 (install throws on *any* failing doctor check). `providers` skips on the
same rule for a state that is a machine's rather than a repo's — no agent CLI
installed yet, which install cannot fix and a user is allowed to be in. -> See:
[doctor.md](doctor.md#providers-skip--the-machine-with-no-agent-cli-yet)

## The app install runs at the workspace root

One `npm install`, at `repoRoot`, never inside a member. The root is the only
place that links `packages/*` into `node_modules`, and both app packages are
workspace members, so the one install covers them too.

An install in `app/server` and `app/ui` only would leave `yaco-codex-transcribe`
unresolved: `app/server/src/routes/voice.ts` imports it **bare** and no manifest
declares it. `npm install -g yaco-cli` does not need it.

**Do not repair that package by declaring it as an app dependency.**
`app/server/scripts/build.mjs` externalises exactly the *declared* dependencies
and inlines this one precisely because it is not declared. Declaring it would
make the published `dist/yaco-app.mjs` `import` a package that is never
published. The linking belongs to the install, not to the manifest.
`app/server/test/workspace-resolution.test.ts` is the detector: it reads the
workspace specifiers off `app/server`'s own source and asserts each resolves
inside the checkout, so `scripts/verify.sh` fails at `server test` when the
linking is missing.

Two things disqualify a root, and both are **reported as a skipped action**
rather than done silently:

| Condition | Why |
|---|---|
| `isYacoCheckout(repoRoot)` is false | `npm install` in whatever directory a package user happened to be standing in is not a step, it is an accident. Repository identity, the same question the registry step asks — not the presence of an `app/` directory |
| `repoRoot` does not **own its `node_modules`** | a linked worktree's is not its own. `scripts/worktree-provision.sh` builds it as a *mirror*: every third-party package, and `.package-lock.json` itself, is a symlink into the main checkout's tree, so `npm install` there is a reconciler pointed at somebody else's data — it would write through those symlinks and rewrite the main checkout's `node_modules` from the worktree's branch. The action names `scripts/worktree-provision.sh` instead |

`nodeModulesOwner()` answers the second, and **`unknown` is one of its three
answers** — only a confirmed `self` proceeds. Two steps, because git can answer
only the second:

1. **Is a repository here at all?** A filesystem fact needing no subprocess: no
   `.git` entry, no repository, and an export owns whatever it has.
2. **What kind?** `git rev-parse --git-dir --git-common-dir`. Only a linked
   worktree makes the two differ — its own `…/.git/worktrees/<name>` against the
   repository they all share.

`.git` being a *file* looks like step 2's question and is not: a submodule and a
repository created with `--separate-git-dir` both carry a `gitdir:` file while
owning their `node_modules` outright, and skipping their install would break the
very thing this step exists to fix.

A repository git cannot read — no `git` on `$PATH`, a dubious-ownership refusal,
damaged metadata, output that will not parse — is **`unknown`, and skips**.
Reading a failed probe as ownership is how a real worktree with a broken git
would walk straight into the write-through it is protected from.

## Global links are additive

`~/.claude/skills` is a **real directory** shared with the user's other skill
sources; `installGlobalLinks` plants one symlink per skill listed in
`package-root.ts#PACKAGED_SKILLS_DIR` (the directory IS the manifest — no
hardcoded list), then keeps `~/.agents/skills` as a whole-dir symlink to it.
It gates on the manifest being a directory (missing/non-dir ⇒ `ENV` exit 3 —
a package that cannot show its own skills is broken, not merely bare) and never
claims a tool's global instruction file — a user's own global rules are left
byte-for-byte alone.

**The manifest is a package asset.** `agent-config/global/` is mirrored into
`cli/agent-config/` at build time and shipped in the tarball, so `npm i -g
yaco-cli` delivers the skills too and the links never name a checkout. -> See:
[the mirror](../../dev/cli/workflow.md#the-skills-mirror) for how it gets there
and what that costs a skill author.

Container migration and conflicts: a whole-dir symlink at `~/.claude/skills`
pointing at **a** yaco skills directory (relative targets resolved against the
link's directory, never cwd) is migrated in place without `--force`, as is a
dangling one; a symlink into anything else is **refused** (`CONFLICT`) unless
`--force`; a regular file there is refused unconditionally (`IO`). Per-skill
merge is additive: a same-name real file/dir is **kept** (never clobbered, even
with `--force`, reported as `keep <name>`), a live foreign link is skipped
without `--force`, a dangling link is replaced. Links already on target are
silent no-ops, which keeps re-runs idempotent. `--skip-links` leaves everything
alone.

### Whose link is it — `isYacoSkillsDir`

Moving the manifest into the package made every link a previous release planted
differ from the desired target, and the additive rules above would have read all
22 as user-managed and left them pointing into a clone the user is free to
delete. An upgrade that silently does nothing, until it breaks.

So a link into `<root>/agent-config/global/skills` is treated as *this
installer's own earlier output* and migrated without `--force` — but only when
`<root>` passes the same `isYacoCheckout` identity test the registry uses. The
shape locates the candidate; identity decides. Taking the layout as proof was
tried and is wrong for exactly the reason it is wrong for the registry: a
dotfiles repo or a forked skill source can carry those three directories, and
retargeting *those* links is the one thing an additive install promises never to
do. A dangling target is repaired whoever made it — it serves nobody.

`yaco doctor`'s `skills-link` check mirrors the installer's tolerance: it
requires every shipped skill name to resolve inside the real-directory
container, accepts user overrides of any shape, and **counts them in its
detail** so a report does not read as a clean install while part of it is
somebody else's.

A link of an earlier install to a skill that the package has no more dangles after
an upgrade in the same prefix. Install removes it (`remove skill <name>`). The same
`isYacoSkillsDir` test applies, so a dangling link to a folder of the user, to another
npm prefix or to a deleted clone stays.

## Installed Binary Boundary

`cli/dist/` is a local build artifact. Provider hooks never call it; installed
hook commands point at `$BIN_DIR/yaco agent hook-event <Event>` (default
`$HOME/.local/bin/yaco`). Therefore any change to hook handling, provider
adapters, tmux lifecycle, or wrapper behavior must be installed with
`tools/install.sh --cli-only` before running live Claude/Codex checks.
`cli/package.json#test:integration` enforces this by running `npm run reinstall`
before the tmux-backed integration suite.

The installed executable is `<prefix>/bin/yaco`, an npm symlink to the package's
`bin/yaco.mjs`, whose shebang is `#!/usr/bin/env node`. **`node` therefore has to
be on `$PATH` wherever a hook fires**. This is the ordinary npm global-bin
contract.

The launcher keeps the compiled bundles in `$YACO_HOME/cache/compile`, because hooks
start `yaco` at each event. You can delete this folder. Without a YACO home there is
no cache.

## Upgrade while sessions and the app run

| Running at the upgrade | Effect |
|---|---|
| an agent session | none: it keeps its wrapper (see [Agent-wrapper write](#agent-wrapper-write)). A hook that fires while npm replaces the package, about 0.2 s, fails once; the next event repairs the state |
| the app server | it keeps its old code until a restart, but calls the installed `yaco` for each write of tasks, projects, schedules and sessions. Restart it after the install; the page says so when the versions differ |
| a `yaco` command | it ends with the code that it started with. When a release changes the lock protocol, let each `yaco task`, `project` and `schedule` command end first |

An install that is stopped at any point is repaired by a second run of the same command.

## Uninstall

```
yaco uninstall [--yes] [--state] [--json]
```

Without `--yes` it changes nothing and lists what it would remove. It finds each thing by the
tests that install uses for its own earlier output:

| Thing | Removed when | Stays |
|---|---|---|
| hooks in `~/.claude/settings.json`, `~/.codex/hooks.json` | the command runs `agent hook-event`, the same test as in [Hook merge](#hook-merge) | each other hook, also one in a group of yaco; the file, as `{}` when nothing else is in it |
| `suppress_unstable_features_warning` in `~/.codex/config.toml` | it is the first line, as install writes it; a file with only this line is deleted, but not a link to one | the same setting at another place |
| links in `~/.claude/skills` | the link has the name of the skill that it points to, in the `yaco-cli` package of any npm prefix (also a deleted one) or in a yaco checkout. The folder itself, when it is a link to such skills | each other link, file and folder |
| `~/.agents/skills` | nothing else is in `~/.claude/skills`, which is then removed too | when the user has skills of their own there: the output names it |
| `~/.yaco` | only with `--state` | without `--state`; a link; a folder that `YACO_HOME` names, because it can have files of the user |

A hook config that it cannot read is an error, and nothing is removed. When a step fails, the
others still run, the error names what was removed and what was not, and a second run does the rest. Install and each `yaco agent start` put the hooks back, so stop the app
first. The package is removed after it, with `npm uninstall -g yaco-cli yaco-app` (for a
clone, `npm uninstall -g --prefix ~/.local yaco-cli`).

**Code path**: `cli/src/commands/uninstall.ts`, `removeYacoHooks` in `lib/core/agent/lifecycle.ts`

## CLI surface

```
yaco install [--cli-only] [--skip-hooks] [--no-registry] [--skip-links]
             [--skip-doctor] [--dry-run] [--force] [--repo <path>]
             [--bin-dir <path>] [--json]
```

| Flag | Effect |
|------|--------|
| `--cli-only` | Skip the workspace-root `npm install` (the app's dependencies) |
| `--skip-hooks` | Skip the `~/.claude/settings.json` + `~/.codex/hooks.json` merge (wrapper script is still written) |
| `--no-registry` | Do not upsert this repo into `${YACO_HOME}/projects.json` |
| `--skip-links` | Do not write the `~/.claude/skills` per-skill links or the `~/.agents/skills` symlink |
| `--skip-doctor` | Do not run `yaco doctor` after install |
| `--force` | Retarget existing skills links whose targets differ (container and per-skill; never a non-symlink) and rebind an existing `yaco` registry entry. Without it, a different `~/.claude/skills` or `~/.agents/skills` link and a different `yaco` registry entry are refused (`CONFLICT`); a single foreign skill link is skipped (see [Global links are additive](#global-links-are-additive) and [Registry safety](#registry-safety-high-5-from-review-pass-1)) |
| `--dry-run` | Print planned actions to stderr (text mode); zero filesystem mutations |
| `--repo <path>` | The yaco checkout (default: `$YACO_REPO_ROOT`). Only a checkout that is named here or there gets `npm install`, which runs its scripts, and the registry entry; the current folder can belong to anybody. Without one, the current folder is only what the trailing `yaco doctor` `task-graph` check reads. |
| `--bin-dir <path>` | Override the bin dir for legacy symlink cleanup AND for resolving the canonical hook command (default: `$YACO_BIN_DIR`, fall back to `$HOME/.local/bin`) |
| `--json` | The success envelope is on stdout, the failure envelope on stderr. In a checkout, `npm install` writes its own output to both streams; `--cli-only` leaves it out |

## Bootstrap dependencies

The CLI has one runtime dependency, `smol-toml`: Node ships no TOML parser, and
the Codex trust gate has to enumerate inline `[hooks]` tables in
`.codex/config.toml` fail-closed. Its build additionally needs `esbuild` and
`typescript`, both devDependencies. `typescript` is deliberately **not** a peer
dependency: npm auto-installs peers, so every `npm i -g yaco-cli` would drag in
23 MB of compiler the CLI never runs.

**Readiness is decided by the pack**, not by inspecting `node_modules`. `npm pack
--workspace cli` runs `prepack`, which is a clean build, so a pack that
succeeds has resolved the whole import graph, emitted both artifacts, and
written the file list. Every cheaper check tried before (a `node_modules`
directory existing; each dependency's own manifest existing) mistook a partially
installed tree for a usable one.

When the pack fails, the CLI workspace's dependencies are installed — and that
install **deletes nothing**.

`npm ci --workspace cli` prunes every workspace it was not asked about, so run
straight at the repo it would take out an app/ install: minutes of native
compilation, removed to fix a problem it cannot even diagnose. The obvious
response is to decide when repairing is safe, and that turned out to be the
wrong question. Every ownership signal tried either cannot survive the operation
it describes or fails open when it is missing:

| Signal | Why it failed |
|---|---|
| `node_modules` exists | a developer's tree and an interrupted bootstrap look identical |
| a marker file inside `node_modules` | npm replaces that directory while installing, so the marker is gone exactly when it is needed |
| `node_modules/.package-lock.json` names only `cli` | absent, truncated, or unreadable records are ambiguous, and treating ambiguity as permission is how a destructive repair gets authorized by *absence of evidence* |

So the repair is not destructive. npm resolves from the manifests and the
lockfile and nothing else, so an isolated copy of those — the root manifest,
the lockfile, and every workspace member's `package.json` — produces the same tree in a directory that is entirely ours to
prune. The result is then **copied into** `node_modules`, never swapped for it.
`.bin` entries and the workspace self-links npm writes are relative, so they
resolve correctly once moved. This is the same non-destructive shape the
Bun-era bootstrap used, which had the identical problem.

Each dependency's own install scripts run in the stage, which is what makes the
copied tree usable. **Both** hidden locks are removed — the staged one, which
omits whatever was already in the destination, and the destination's, which
predates the copy. Neither describes the merged tree, and leaving either would hand a later npm
operation metadata written for a different one. Absent, it verifies instead.

`cli/test/integration/install.test.ts` bootstraps a real `git archive` clone for
each of these paths, and `cli/test/integration/pack.test.ts` takes the tarball
the rest of the way: into a clean prefix, then used from a directory with no
checkout above it.

## Bootstrap → canonical handoff

`tools/install.sh` MUST pass `YACO_REPO_ROOT` and `YACO_BIN_DIR` through the
exec, because:

- `install.ts#namedRepo` takes the `--repo` flag, then `$YACO_REPO_ROOT`. Without
  either, it skips the npm install and the registry entry.
- `package-root.ts#yacoExecutable()` chains `$YACO_PATH` → `$YACO_BIN_DIR/yaco`
  → the first installed `yaco` on `$PATH` → this package's own `bin/yaco.mjs`. Without the env a fresh
  install into a prefix that is not yet on `$PATH` would write hook commands
  naming a *previously* installed yaco, not the one just put there.

`install.ts` exports `YACO_BIN_DIR` before the hook merge only when `--bin-dir` or
`$YACO_BIN_DIR` is given. Its default is a guess and is not exported.

## Canonical hook command (HIGH 4 from review pass 1)

Hook configs written by `yaco install` use the canonical form:

```
"$BIN_DIR/yaco" agent hook-event <Event>
```

- Absolute path; never a runtime plus a source path, because neither the
  runtime nor the checkout is guaranteed to be reachable when the hook fires.
- Resolution order (`package-root.ts#yacoExecutable`): `$YACO_PATH` →
  `$YACO_BIN_DIR/yaco` → an executable `yaco` on `$PATH` →
  `<package-root>/bin/yaco.mjs`. Four rungs, ordered by how deliberately the
  machine said "this is my yaco", and the last one always exists — which is the
  point of resolving from the package root. It replaces two rungs that are gone:
  a `process.execPath` rung that only ever fired for a Bun-compiled binary
  (whose files lived in a virtual filesystem, so the package could not name
  itself), and a literal `"yaco"` last resort that wrote a command failing at
  every hook fire.
- **The PATH rung is load-bearing, not legacy.** `ensureHooks` runs on every
  `agent start` and rewrites a yaco entry whose command has drifted, so without
  it a command run from a checkout would repoint the machine's global hooks at
  that checkout — and they break the moment the worktree is deleted.
- **It is a PATH walk, not `which yaco`.** npm creates a `yaco` shim in every
  workspace's `node_modules/.bin` (this package declares a `bin`) and prepends
  those directories to `$PATH` for the length of an npm script, so the first hit
  under `npm run <anything>` in a checkout *is* that checkout. Those directories
  are skipped and the walk continues; so are relative `$PATH` entries, which
  cannot yield the absolute invocation a later-firing hook needs.
- **Rung 2 is only for an explicit bin dir.** `runInstall` exports
  `$YACO_BIN_DIR` only when `--bin-dir` or the environment supplied one. Its
  default (`~/.local/bin`) is a guess, and exporting the guess made it outrank a
  real installation: `npm i -g yaco-cli` into an nvm prefix followed by `yaco
  install` wrote every hook command back to a stale binary an older bootstrap
  had left behind. `tools/install.sh` always passes one, so the bootstrap still
  names the prefix it just installed into.
- Only the PATH walk is memoized, keyed on `$PATH` itself.
- `bin/yaco.mjs` runs `agent hook-event` from its own bundle, `dist/hook.cjs`: read
  stdin, update state, suppress every failure, exit 0. -> See:
  [architecture.md](architecture.md#hook-installation)
- Ownership (`isYacoHookCommand`, `providers/hooks.ts#hookState`) is one
  vocabulary: a command containing `agent hook-event`. The merge also owns the
  shell command of the live text, which starts with `: yaco live text;`; the
  doctor probe does not look for it. The `yaco-agent-hook`
  marker is still recognized so marker-owned groups from older installs are
  migrated in place.

## Hook merge

Iterates the provider registry (`listProviders()` from
`lib/core/agent/providers`) and calls each provider's `hooks.install()` for
adapters that declare hooks — Claude's resolves to `ensureClaudeHooks`, Codex's
to `ensureCodexHooks` (both in `lib/core/agent/lifecycle.ts`). `install.ts`
plants the wrapper once via `installAgentWrapper` and then calls the adapters'
`hooks.install()` directly rather than `ensureHooks()`, which would re-read and
re-check the wrapper once per provider (not rewrite it — the content check
returns early); the merge stays keyed off each adapter's
`hooks.configPath()`. Adding a provider widens the merge loop with no
install.ts edit.

| Provider | Config | Hooks merged |
|----------|--------|--------------|
| Claude | `~/.claude/settings.json` | 12 events (SessionStart, UserPromptSubmit, Stop, StopFailure, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Notification, PreCompact, PostCompact, SessionEnd), and MessageDisplay. Tool-scoped events use matcher `"*"`; lifecycle events (SessionStart, UserPromptSubmit, Stop, …) carry **no** matcher. SessionEnd uses `timeout: 1`. MessageDisplay is a shell command with `async: false` and `timeout: 1`. |
| Codex | `~/.codex/hooks.json` | 8 events (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PermissionRequest, PreCompact, PostCompact, Stop). All `async: false` (Codex doesn't support async hooks). |

Existing yaco entries are overwritten in place when their command drifts;
unrelated user entries are preserved verbatim, in their original position.
Each event has one yaco group: another one, or one in an event that yaco does not
install, is removed. A hook of the user in a yaco group moves to a group of its own.
The file is replaced by rename, through a symlink if there is one, because a running
provider reads it; a mount point or a file in a read-only folder is written in place. A config that is not JSON of the expected shape is left alone: install
reports `skipped <path> hooks` and doctor fails until its owner repairs it.
yaco ownership is keyed off the hook **command** (`agent hook-event <Event>`, or
`: yaco live text;` at the start, for [the live text](state-contract.md#live-text)),
never the matcher (the legacy `yaco-agent-hook` marker is still recognized so
older installs migrate in place).

> **Matcher pitfall (why lifecycle events carry no matcher).** Claude Code
> evaluates the `SessionStart` matcher against the start *source*
> (`startup|resume|clear|compact`), and any value with a non-word char is
> compiled as a regex. A label like `yaco-agent-hook` therefore matches no
> source and silently disables the hook — sessions then linger in `starting`
> until the slower screen-scrape fallback fires. Lifecycle groups are emitted
> with the matcher omitted (= match all); `UserPromptSubmit`/`Stop` ignore the
> matcher entirely.

## Agent-wrapper write

`${YACO_HOME}/agent-wrapper.sh` has exactly **one writer**,
`ensureAgentWrapperScript()` in `lib/core/agent/lifecycle.ts`, and it replaces
the file by **rename, never by rewriting it in place**. `install.ts` calls it and
adds only the action reporting; `ensureHooks()` — every `yaco agent start` —
calls the same one. Content comes from exactly one source,
`readAgentWrapperScript()`, which reads `<package-root>/scripts/agent-wrapper.sh`
or throws `INTERNAL`.

Both halves of that are load-bearing, and each was a live bug:

**Why a rename.** This file is *executing* while install replaces it. Every live
session is a `bash agent-wrapper.sh` holding the inode open at a byte offset —
bash reads a script incrementally and seeks back to just past the command it
consumed — and the wrapper does not `exec` the provider (its last statement is
`bash -lic 'exec "$@"' _ "$@"`), so that outer shell sits parked at the file's
EOF offset for the *whole session*. `writeFileSync` on an existing path is
`O_TRUNC`: it refills the same inode, and the parked shell then reads whatever
the new file has at its old offset. Demonstrated at the real wrapper's scale: the
shell re-executed a command it had already run and finished by executing a
*different version's* tail, exit 0; in the real control flow it died with a
syntax error and **exit 2** — the code its own EXIT trap hands to `mark-crashed`,
so a healthy session tombstones itself as crashed. A rename swaps the directory
entry only: the old inode stays intact for the shells still on it, and every
session started afterwards opens the new one.

**One writer.** A second writer of this file, or one that truncates it, breaks the
sessions that run.

Four details the rename depends on, each with a failure mode no outcome
assertion can see: the temp is a **sibling** (`rename(2)` is `EXDEV` across
filesystems and `$TMPDIR` is routinely a different one), created **exclusively**
(`wx`, so the write can never follow a symlink planted at that path), **chmod
0755 before the rename** (after it, a session starting in the gap `exec`s a
non-executable file), and removed on **every failure past the exclusive create**
— EEXIST at the create itself is the one exemption, because that is the proof the
file is not ours to delete.

The content check short-circuits an unchanged wrapper, so `install` reports
`wrote <path>` only on a real change and no inode is swapped for a no-op.

-> See: [src/lib/core/agent/lifecycle.ts](../../../cli/src/lib/core/agent/lifecycle.ts),
[test/unit/core/agent/wrapper-atomic-write.test.ts](../../../cli/test/unit/core/agent/wrapper-atomic-write.test.ts)

There is no fallback chain. A missing packaged asset is a broken install and says so.

## Registry safety (HIGH 5 from review pass 1)

`upsertRegistry` REFUSES to overwrite a malformed `${YACO_HOME}/projects.json`.
On parse failure it throws `CliError(ENV, ...)` with the path + reason and a
"refusing to overwrite" message; the corrupt file is left byte-for-byte
unchanged. Operator must repair or remove the file manually before re-running
`yaco install`.

On a valid registry, install drops legacy ids (`workflow`, `multmux`,
`agent-config`) and upserts exactly one `{id:"yaco", path: repoRoot}` entry.
Idempotent: same input → no write.

## Legacy bin sweep

`$BIN_DIR/mt` and `$BIN_DIR/multmux` symlinks (left over from the multmux
package's prior install footprint) are removed. Regular files at those paths
are untouched — only symlinks are removed.

## `--json` discipline (MEDIUM 6 from review pass 1)

In `--json` mode, yaco writes no progress to stderr:

- The trailing doctor run is quiet (no per-check `doctor: PASS ...` lines on
  stderr). The doctor report is folded into `data.doctor` of the install
  envelope (`{checks, summary}`).
- `--dry-run` `plan:` lines are gated on `!json`, so `install --dry-run
  --json` is plan-on-stdout-only as well.

Text mode keeps the human-readable progress: per-check doctor lines + the
`plan:` mirror are both written to stderr so a human running `yaco install`
sees what is happening as it happens.

## Trailing doctor

After all install side effects, `yaco install` runs `runAllChecks(repoRoot)`
in-process and throws `INVALID` (exit 1) when any check failed. With
`--json`, the report is `data.doctor` on success and `error.details` on failure.
Text mode prints one line for each check.

`--skip-doctor` opts out — used by tests, by `tools/install.sh --skip-doctor`
when the operator wants to defer the check, and as the escape hatch when a
known doctor-fail is being repaired in a follow-up step.

## Tests

- `cli/test/unit/commands/install.test.ts` — `runInstall` direct calls under
  isolated `$HOME` / `$YACO_HOME` / `$YACO_BIN_DIR` / `$YACO_REPO_ROOT`. Covers
  the 8 yc-install-doctor acceptance criteria plus the 5 HIGH + 1 MEDIUM bugs
  from review pass 1: idempotency, dry-run, hook merge semantics (subprocess
  to bypass `mock.module`), legacy bin cleanup, canonical hook command
  (subprocess), registry safety, `--json` stderr discipline, `--repo`
  wire-through. The workspace-root install is asserted through an `npm` shim on
  `$PATH` that runs nothing and records the directory it was run in: the
  recorded set must be exactly `[repoRoot]`, which is both halves of the
  contract — the root is installed, and no member is.
- `cli/test/unit/commands/workspace-root-install.test.ts` — the same two claims
  against the real tools, because a shim cannot settle either: **npm** on a
  network-free fixture workspace (a root install links `packages/*`, the member
  install it replaced does not), and **git** on real repositories (a linked
  worktree is skipped; a `--separate-git-dir` checkout, which carries the same
  `gitdir:` file, is not). In the unit project, which `scripts/verify.sh` runs —
  `test/integration/` is outside the gate, and a regression test outside the
  gate is decoration.
- `cli/test/integration/install.test.ts` — `tools/install.sh` end-to-end from
  a clean `$BIN_DIR` (builds + chains + exits 0) plus the static AC1 grep on
  `install.sh` content.
