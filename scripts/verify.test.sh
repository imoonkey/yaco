#!/usr/bin/env bash
# Hermetic test for scripts/verify.sh — runs a copy of it in a throwaway root,
# where a stub `npm` stands in for every slow step. The stub reads what to do
# from FAIL (it fails), HANG (it starts a child and does not end) and DURING (a
# command that the server test runs).
#
# Run: bash scripts/verify.test.sh [bash-to-test]   # e.g. a bash 3.2 binary
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
shell="${1:-bash}"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
pass=0
fail=0

mkdir -p "$root"/{bin,scripts,tools,cli,app/ui,app/server}
cp "$here/verify.sh" "$root/scripts/verify.sh"
echo 'echo keepalive' >"$root/tools/claude-usage-keepalive.test.sh"
echo 'echo provision' >"$root/scripts/worktree-provision.test.sh"
cat >"$root/bin/npm" <<'STUB'
#!/usr/bin/env bash
[ "$*" != -v ] || { echo 1.0.0; exit; }
id="$(basename "$PWD"):$*"
echo "begin $id"
if [[ "$id" =~ ${HANG:-^$} ]]; then
  [ -z "${DEAF:-}" ] || trap '' TERM
  sleep 300 &
  echo "$!" >>"$PIDS"
  wait
  sleep 300
fi
[ "$id" != server:test ] || eval "${DURING:-}"
sleep 0.1
echo "end $id"
[[ ! "$id" =~ ${FAIL:-^$} ]]
STUB
chmod +x "$root/bin/npm"
export PATH="$root/bin:$PATH" PIDS="$root/pids"
unset CI VERIFY_FORCE "${!GIT_@}"

check() { # check <name> <command...>
  local name="$1"
  shift
  if "$@"; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    echo "FAIL: $name" >&2
    cat "$root/out" >&2
  fi
}
run() { : >"$PIDS"; "$shell" "$root/scripts/verify.sh" >"$root/out" 2>&1; rc=$?; }
has() { grep -qF -- "$1" "$root/out"; }
# Each step in the group that hangs has recorded a child; none may be alive.
no_child() {
  local pid
  [ -s "$PIDS" ] || return 1
  while read -r pid; do ! kill -0 "$pid" 2>/dev/null || return 1; done <"$PIDS"
}
# Each "begin X" line has its "end X" on the next line.
blocks_whole() { awk '/^begin /{b=substr($0,7);next} /^end /{if(substr($0,5)!=b)bad=1} END{exit bad}' "$root/out"; }

run
check "all pass: exit 0" [ "$rc" = 0 ]
check "all pass: 11 steps" [ "$(grep -c '^verify: ▶' "$root/out")" = 11 ]
check "all pass: output does not mix" blocks_whole

# One step fails while two hang.
export FAIL='^ui:run lint' HANG='^cli:run test$|^tmp.*:run build'
run
check "failure: exit 1" [ "$rc" = 1 ]
check "failure: names the step" has "step failed: ui lint"
check "failure: names a stopped step" has "stopped: cli test"
check "failure: starts no later step" eval '! has "start: server test"'
check "failure: no child is left" no_child

# A step that ignores TERM is killed.
export DEAF=1
run
check "deaf step: exit 1" [ "$rc" = 1 ]
check "deaf step: no child is left" no_child
unset DEAF

# Two steps fail together: both are named.
export FAIL='yaco-codex-transcribe' HANG='^cli:run test$'
run
check "two failures: names the first" has "step failed: codex transcribe typecheck"
check "two failures: names the second" has "step failed: codex transcribe test"

# A signal to verify.sh stops the steps too.
export FAIL='^$'
: >"$PIDS"
"$shell" "$root/scripts/verify.sh" >"$root/out" 2>&1 &
verify_pid=$!
for _ in $(seq 50); do [ -s "$PIDS" ] && break; sleep 0.1; done
kill -TERM "$verify_pid"
wait "$verify_pid"
rc=$?
check "TERM: exit 143" [ "$rc" = 143 ]
check "TERM: no child is left" no_child

# --- a pass is recorded --------------------------------------------------------
# The root becomes a git repo with an install and a second worktree. Each case
# starts with no record; `green` makes one.
export HANG='^$'
printf '%s\n' /bin /out /pids node_modules >"$root/.gitignore"
mkdir -p "$root"/node_modules/{.bin,dep,@scope}
ln -s ../dep "$root/node_modules/@scope/pkg"
touch "$root"/node_modules/dep/{good,bad}
ln -s ../dep/good "$root/node_modules/.bin/dep"
ln -s ../yaco-cli/dist/none "$root/node_modules/.bin/not-built"
echo lock >"$root/node_modules/.package-lock.json"
ln -s ../cli "$root/node_modules/yaco-cli"
touch "$root/cli/a" "$root/app/ui/a" "$root/app/server/a"
g() { git -C "$root" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@" >/dev/null 2>&1; }
g init && g add -A && g commit -m one || { echo "cannot make the fixture repo" >&2; exit 1; }

records="$root/.git/verify-passed"
ran() { [ "$rc" = 0 ] && has "all steps passed"; }
skipped() { [ "$rc" = 0 ] && has "this content passed at 2" && ! has "start:" && [ "$(wc -l <"$root/out")" -eq 1 ]; }
recorded() { [ -n "$(ls "$records" 2>/dev/null)" ]; }
green() { rm -rf "$records"; run; check "$1: the first run runs and records" eval 'ran && recorded'; }

green "skip"
run
check "skip: the second run does not run" skipped
g commit --allow-empty -m two
run
check "skip: another commit with the same tree" skipped
g worktree add "$root/bin/wt"
cp -RP "$root/node_modules" "$root/bin/wt/"
rm -r "$root"/bin/wt/node_modules/{dep,@scope}
ln -s "$root"/node_modules/{dep,@scope} "$root/bin/wt/node_modules/"
"$shell" "$root/bin/wt/scripts/verify.sh" >"$root/out" 2>&1; rc=$?
check "skip: another worktree" skipped
rm "$root/bin/wt/node_modules/yaco-cli"
ln -s "$root/cli" "$root/bin/wt/node_modules/yaco-cli"
"$shell" "$root/bin/wt/scripts/verify.sh" >"$root/out" 2>&1; rc=$?
check "a worktree with the cli of another checkout: runs" ran

green "forced"
VERIFY_FORCE=1 run
check "forced: runs" ran
CI=true run
check "CI: runs" ran
rm -rf "$records"
CI=true run
check "CI: no record" eval 'ran && ! recorded'

green "dirty"
echo x >"$root/cli/a"
run
check "dirty: runs" ran
rm -rf "$records"
run
check "dirty: no record" eval 'ran && ! recorded'
g checkout cli/a

green "untracked"
touch "$root/cli/new"
run
check "untracked: runs" ran
rm -rf "$records"
run
check "untracked: no record" eval 'ran && ! recorded'
rm "$root/cli/new"

# Git ignores it, so its status is clean, but the tools read it.
echo 'cli/src/*.local.ts' >>"$root/.gitignore"
mkdir -p "$root/cli/src" "$root/cli/dist"
echo dist >>"$root/.gitignore"
touch "$root/cli/dist/out" "$root/cli/src/a" "$root/cli/src/.DS_Store"
echo .DS_Store >>"$root/.gitignore"
g add -A && g commit -m ignore
green "ignored output"
run
check "ignored output: does not run" skipped
touch "$root/cli/src/x.local.ts"
run
check "ignored source: runs" ran
rm -rf "$records"
run
check "ignored source: no record" eval 'ran && ! recorded'
rm "$root/cli/src/x.local.ts"

green "new content"
echo x >"$root/cli/a"
g commit -am three
run
check "new content: runs" ran

rm -rf "$records"
DURING='echo y >../../cli/a' run
check "changed during the run: no record" eval 'ran && ! recorded'
g checkout cli/a
DURING='echo y >../../cli/a; git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qam four' run
check "committed during the run: no record" eval 'ran && ! recorded'

green "sparse"
g update-index --skip-worktree cli/a
rm "$root/cli/a"
run
check "a file that git skips: runs" ran
g update-index --no-skip-worktree cli/a
g checkout cli/a

rm -rf "$records"
FAIL='^ui:run lint' run
check "red: no record" eval '[ "$rc" = 1 ] && ! recorded'
green "red after green"
FAIL='^ui:run lint' VERIFY_FORCE=1 run
check "red after green: takes the record back" eval '[ "$rc" = 1 ] && ! recorded'
green "locked record"
chmod a-w "$records"
FAIL='^ui:run lint' VERIFY_FORCE=1 run
check "a record that cannot go: exit 1 before the steps" eval '[ "$rc" = 1 ] && ! has "start:"'
chmod u+w "$records"

green "other node"
printf '#!/bin/sh\necho v0.0.1\n' >"$root/bin/node"
chmod +x "$root/bin/node"
run
check "other node: runs" ran
# The same path, so only the version differs.
printf '#!/bin/sh\necho v0.0.2\n' >"$root/bin/node"
run
check "other node version: runs" ran
printf '#!/bin/sh\necho v0.0.3\nexit 1\n' >"$root/bin/node"
rm -rf "$records"
run
check "a tool that fails: no record" eval 'ran && ! recorded'
rm "$root/bin/node"

# A git that prints the right answer and then fails for what `git-bad` matches.
printf '#!/usr/bin/env bash\n%q "$@" || exit\n[[ ! "$*" =~ $(cat %q) ]]\n' "$(type -P git)" "$root/bin/git-bad" >"$root/bin/git"
chmod +x "$root/bin/git"
echo '^$' >"$root/bin/git-bad"
green "git that works"
rm -rf "$records"
DURING='echo "hash-object --stdin" >../../bin/git-bad' run
check "git fails at the end: no record" eval 'ran && ! recorded'
echo git-common-dir >"$root/bin/git-bad"
run
check "git cannot name its folder: no record" eval 'ran && ! recorded'
rm "$root/bin/git"

green "other install"
echo lock2 >"$root/node_modules/.package-lock.json"
run
check "other install: runs" ran
mkdir "$root/node_modules/dep2"
run
check "other packages: runs" ran
mv "$root/node_modules/.bin/dep" "$root/node_modules/.bin/dep3"
run
check "other name of a link: runs" ran
mv "$root/node_modules/.bin/dep3" "$root/node_modules/.bin/dep"
ln -sfn ../dep/bad "$root/node_modules/.bin/dep"
run
check "other target of a link: runs" ran
ln -sfn ../dep2 "$root/node_modules/@scope/pkg"
run
check "other target of a scoped package: runs" ran
mv "$root/node_modules/.bin" "$root/node_modules/dep/.bin"
ln -s dep/.bin "$root/node_modules/.bin"
rm -rf "$records"
run
check "the command folder is a link: no record" eval 'ran && ! recorded'
rm "$root/node_modules/.bin"
mv "$root/node_modules/dep/.bin" "$root/node_modules/.bin"
green "command folder back"
printf '#!/bin/sh\nexit 1\n' >"$root/bin/find"
chmod +x "$root/bin/find"
rm -rf "$records"
run
check "find fails: no record" eval 'ran && ! recorded'
rm "$root/bin/find"
rm -rf "$records" "$root/node_modules/.package-lock.json"
run
check "no install: no record" eval 'ran && ! recorded'

echo "verify.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
