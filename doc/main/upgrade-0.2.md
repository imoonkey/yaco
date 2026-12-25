# Update from 0.1.0 to 0.2

From 0.2.0 you need only step 1, and the part about `.env` in step 3.

Let `yaco` commands that still run come to an end first. Agent sessions can stay open.

## 1. Install

```bash
npm install -g yaco-cli@0.2.1 yaco-app@0.2.1
yaco install
```

npm 12 runs no install script without permission. On Linux, `node-pty` needs its script, or the
app does not start: use `npm install -g --allow-scripts=node-pty yaco-cli@0.2.1 yaco-app@0.2.1`.

Restart `yaco-app` and reload each open page. From a clone: pull, run `tools/install.sh`, and
restart the app.

## 2. Move the plan of each project

0.2 reads only `.yaco/plan` and `.yaco/worktrees`, and no `yaco.toml`. Do this with no agent at
work in the project and nothing to commit (`git status`). If `.yaco/plan` exists already, look at
it and move it away first.

```bash
mkdir -p .yaco/worktrees
[ ! -e .yaco/plan ] && git mv plan .yaco/plan && git commit -m "chore: move the plan to .yaco"
git worktree move .worktrees/<name> .yaco/worktrees/<name>    # for each worktree
echo '/.yaco/worktrees/' >> .git/info/exclude
yaco task list                                                # shows your tasks again
```

- **Plan in git, also as a submodule:** merge the commit into each task branch, so that its
  worktree has the new folder. If files stay in `plan/` after the merge, move them too.
- **Private plan** (git of the project ignores it, or it is a repository of its own): first delete
  the line for `plan` from `.gitignore`, if there is one; it also hides `.yaco/plan`. In place of
  the second line, use `[ ! -e .yaco/plan ] && mv plan .yaco/plan`, then `yaco plan init`, then
  `yaco worktree create <name>` for each worktree.
- **A project with submodules:** git cannot move a worktree that has them. Commit and push all in
  that worktree, also in its submodules. When the plan is a submodule, first merge the commit of
  the move into its branch. Then make it again on its branch:
  `git worktree remove --force .worktrees/<name>`, `yaco worktree create <name>`, and
  `git submodule update --init` in the new folder. `--force` deletes what is not committed.
- **`plan` is a link:** make `.yaco/plan` a link to the same folder.
- **You have a `yaco.toml`:** use the plan folder that it names, and put the tasks into
  `.yaco/plan/tasks/`; a single task file must have the name `tasks.json`. The worktrees are in
  `.worktrees`, also when the file names another folder. Then delete `yaco.toml`.
- **`.git` is a file that names `.bare` beside it:** the worktrees are in `.bare/.worktrees/`.
- Paths below `plan/` in your tasks change to `.yaco/plan/`.

## 3. Host names

`localhost`, names that end in `.local`, and IP addresses need nothing. For another name, set this
in the environment of the app, or in `~/.yaco/.env` (from a clone also `app/server/.env`):

```bash
YACO_ALLOWED_HOSTNAMES=my-desktop,.example.ts.net
```

0.2.0 reads `.env` in the folder where you start `yaco-app` instead. From 0.2.1 that file is not
read: move its settings to `~/.yaco/.env`. The app does not start while a `YACO_`,
`WORKFLOW_`, `WECHAT_` or `WHATSAPP_` setting is only there, and names it.

## 4. Changed behavior

- A bare git repository does not work as a project. Add a worktree of it.
- `yaco agent` refuses a flag that it does not know (`start` and `send` pass it on).
- `capture`, `kill` and `send` of a session that does not exist: `NOT_FOUND`, exit code 1 (was
  `INTERNAL`, 5). `kill --all` fails when a session was not ended.
- `--wait` ends with an error when the turn failed or was interrupted.
- `yaco project move` stops with `CONFLICT` when a live Codex session writes to its logs (`--force`
  goes on), and `yaco agent kill` when the agent runs in another tmux server.
- The first `yaco task set` in a subfolder that is not a registered project fails with `NOT_FOUND`.
- `yaco worktree merge` refuses a detached `HEAD` and a checkout of another branch.
- `yaco paths project --json` gives `plan`, `tasks`, `worktrees` and `docs`.
- Exports that are gone: `map` and `unwrap` of `core/result`; `formatJson` of `core/task`; and of
  `core/paths` `readYacoProjectPaths`, `YacoProjectPaths`, `DEFAULT_PROJECT_PATHS`,
  `parseScopedToml`, `ParsedTomlSections`, `addProject`, `removeProject`, `writeProjects`. Use
  `PLAN_DIR`, `TASKS_DIR`, `WORKTREES_DIR`, `resolveDocsDir` and the command `yaco project`.

## Back to 0.1.0

Only when you must: the security faults come back with it. Stop the app, install
`yaco-cli@0.1.0 yaco-app@0.1.0`, run `yaco install`, and move `.yaco/plan` back to `plan` and the
worktrees back to `.worktrees`. Projects and open sessions stay.
