#!/usr/bin/env bash
# scripts/verify.sh — the single verify entry for this repo.
#
# Runs every component's build/lint/test. Steps that do not affect each other run
# at the same time. The output of a step prints as one block when the step ends.
# At a failure it names each step that failed, stops the steps that still run,
# and exits non-zero; exits 0 only when all steps pass, or when they passed before
# on the same content (see content_key). VERIFY_FORCE=1 always runs the steps.
# Pure shell with no CLI/TS dependency, so it is callable from scripts/gate.sh,
# a hook, or a human shell identically. Must work with bash 3.2 (macOS).
set -uo pipefail
# Job control gives each step its own process group, so a stop reaches the
# processes that npm and the test runners start.
set -m

# Repo root resolved from this script's own location (hardcoded convention,
# same as scripts/worktree-provision.sh) — never from cwd or git probing.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root" || exit 1
logs="$(mktemp -d)" || exit 1

# One entry for each step, by number. An empty pid means that the step has ended.
count=0
names=()
pids=()

# start <name> <dir> <cmd...> : run <cmd> in the background, cwd = repo_root/<dir>.
start() {
  local name="$1" dir="$2"
  shift 2
  echo "verify: … start: $name"
  (cd "$repo_root/$dir" && "$@") >"$logs/$count" 2>&1 </dev/null &
  names[count]="$name"
  pids[count]=$!
  count=$((count + 1))
}

# finish : wait for the started steps and print each one when it ends. After a
# failure it looks one more time, so that steps that fail together are all named,
# and exits; the EXIT trap then stops the other steps.
finish() {
  local i rc running=1 failed=0 last_look=0
  while [ "$running" = 1 ] && [ "$last_look" = 0 ]; do
    running=0
    last_look="$failed"
    for ((i = 0; i < count; i++)); do
      [ -n "${pids[i]}" ] || continue
      if kill -0 "${pids[i]}" 2>/dev/null; then
        running=1
        continue
      fi
      wait "${pids[i]}"
      rc=$?
      # The step has ended, but a process that it started can still run.
      kill -KILL -- "-${pids[i]}" 2>/dev/null
      pids[i]=""
      echo "verify: ▶ ${names[i]}"
      cat "$logs/$i"
      if [ "$rc" != 0 ]; then
        failed=1
        echo "verify: ✗ step failed: ${names[i]}" >&2
      fi
    done
    [ "$running" = 0 ] || sleep 0.2
  done
  [ "$failed" = 0 ] || exit 1
}

# signal_running <signal> : send it to the group of each step that still runs.
# Returns non-zero when no such group is left.
signal_running() {
  local i left=1
  for ((i = 0; i < count; i++)); do
    [ -n "${pids[i]}" ] && kill "-$1" -- "-${pids[i]}" 2>/dev/null && left=0
  done
  return "$left"
}

# stop : the EXIT trap. TERM lets a test runner clean up; KILL ends the rest.
stop() {
  local i
  trap '' INT TERM HUP
  for ((i = 0; i < count; i++)); do
    [ -z "${pids[i]}" ] || echo "verify: stopped: ${names[i]}" >&2
  done
  signal_running TERM
  for ((i = 0; i < 25; i++)); do
    signal_running 0 || break
    sleep 0.2
  done
  signal_running KILL
  rm -rf "$logs"
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# content_key : print one hash of all that a result depends on: the git tree, the
# installed dependencies and the tools. Fails when a part is not known, or when the
# files are not the tree: a change, an untracked file, a file that git skips, an
# ignored file in a source folder.
content_key() {
  local LC_ALL=C changes skipped ignored main facts
  shopt -s nullglob
  changes="$(git status --porcelain --untracked-files=normal)" && [ -z "$changes" ] || return
  skipped="$(git ls-files -v | sed '/^H /d')" && [ -z "$skipped" ] || return
  ignored="$(git ls-files --others --ignored --exclude-standard --directory |
    sed -En -e '/(^|\/)\.DS_Store$/d' -e '/^"?(tools|agent-config|(.*\/)?(src|tests?|scripts))\//p')" &&
    [ -z "$ignored" ] || return
  main="$(cd "$git_dir/.." && pwd -P)" || return
  facts="$(
    git rev-parse --verify --quiet HEAD:./ &&
      git hash-object node_modules/.package-lock.json &&
      printf '%s\n' {,*/,*/*/}node_modules/{,.bin/,@*/}* &&
      # A command link is relative, and can point to a build output that is not there.
      # Its text is sufficient only when its folder is not a link too.
      linked="$(find {,*/,*/*/}node_modules/.bin -maxdepth 0 -type l)" && [ -z "$linked" ] &&
      readlink {,*/,*/*/}node_modules/.bin/* &&
      # Where each package is. A worktree links to the packages of the main
      # checkout, but must have its own workspace packages.
      realpath {,*/,*/*/}node_modules/{,@*/}* |
      sed -e "s|^$main\(.*/node_modules/\)|main\1|" -e "s|^$(pwd -P)/|own/|" &&
      # Some tests look for the agent CLIs on PATH.
      { type -P node npm git tmux claude codex || true; } &&
      uname -sm && node -v && npm -v && git --version && tmux -V
  )" 2>/dev/null || return
  git hash-object --stdin <<<"$facts"
}

# A green run leaves a file with its time, in the git folder that all worktrees
# share. A run removes the file first, so a red run also takes back an old pass.
record=""
git_dir="$(git rev-parse --git-common-dir 2>/dev/null)" && key="$(content_key)" || key=""
if [ -n "$key" ] && [ -z "${CI:-}" ]; then
  record="$git_dir/verify-passed/$key"
  if [ -z "${VERIFY_FORCE:-}" ] && [ -s "$record" ]; then
    echo "verify: ✓ this content passed at $(cat "$record"); VERIFY_FORCE=1 runs it again"
    exit 0
  fi
  rm -f "$record" || exit 1
fi

# The CLI's gates are separate steps on purpose. `npm run test` passes on code
# that does not type-check (Vitest strips types, it does not check them) and on
# code that does not build, so a single test step reported green for both classes
# of breakage. The build goes first: the server test reads `cli/dist`.
start "cli build" cli npm run build
finish

start "keepalive test" . bash tools/claude-usage-keepalive.test.sh
# Hermetic: builds throwaway repos under mktemp, touches no real checkout.
start "worktree provision test" . bash scripts/worktree-provision.test.sh
start "cli typecheck" cli npm run typecheck
start "cli test" cli npm run test
start "codex transcribe typecheck" . npm run typecheck --workspace yaco-codex-transcribe
start "codex transcribe test" . npm test --workspace yaco-codex-transcribe
start "ui lint" app/ui npm run lint
start "build" . npm run build
finish

# Alone: tasks-read-starvation.test.ts measures time and fails beside other steps.
start "server test" app/server npm test
finish

# The pack smoke is the only step that leaves the checkout: it packs the
# tarball, installs it into a clean prefix, and uses it from a directory with no
# yaco above it. Nothing above it can see a broken `files` allowlist or an
# exports target that resolves only because `src/` happens to be next door.
# Alone and last: `prepack` deletes `cli/dist`, which other steps read.
start "cli pack smoke" cli npm run test:pack
finish

if [ -n "$record" ] && end_key="$(content_key)" && [ "$end_key" = "$key" ]; then
  mkdir -p "${record%/*}" && date '+%Y-%m-%d %H:%M:%S %z' >"$record"
fi
echo "verify: ✓ all steps passed"
