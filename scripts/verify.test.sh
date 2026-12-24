#!/usr/bin/env bash
# Hermetic test for scripts/verify.sh — runs a copy of it in a throwaway root,
# where a stub `npm` stands in for every slow step. The stub reads what to do
# from FAIL (it fails) and HANG (it starts a child and does not end).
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
id="$(basename "$PWD"):$*"
echo "begin $id"
if [[ "$id" =~ ${HANG:-^$} ]]; then
  [ -z "${DEAF:-}" ] || trap '' TERM
  sleep 300 &
  echo "$!" >>"$PIDS"
  wait
  sleep 300
fi
sleep 0.1
echo "end $id"
[[ ! "$id" =~ ${FAIL:-^$} ]]
STUB
chmod +x "$root/bin/npm"
export PATH="$root/bin:$PATH" PIDS="$root/pids"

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

echo "verify.test: $pass passed, $fail failed"
[ "$fail" = 0 ]
