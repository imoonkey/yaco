#!/bin/bash
# yaco agent session wrapper — handle + createdAt passed explicitly, global state dir.
# Sole shell exception in the agent runtime (per Shell Boundary in the design):
# the EXIT trap must fire even if the tmux pane dies abruptly, which TypeScript
# can't observe from outside. Everything else (hooks, lifecycle) lives in TS.
sd="${YACO_AGENT_SESSIONS_DIR:-${YACO_HOME:-$HOME/.yaco}/sessions}"
sn="${1:?wrapper requires handle as first arg}"
created_at="${2:?wrapper requires createdAt as second arg}"
shift 2

# A report from a previous generation of this handle is not about this run.
rm -f "$sd/.exit-$sn"

# The provider's own last words, salvaged from the pane that is about to
# vanish. This runs from the EXIT trap, while the pane still exists — the
# wrapper IS its process — which is the only moment the output behind a "died
# during bootstrap" is still readable; from outside, tmux has already destroyed
# it. Written beside the state file as `.exit-<handle>`: createdAt (the same
# generation discriminator the crash tombstone uses), the exit code, then up to
# 40 lines of text. `yaco agent start` reads it and removes it.
#
# Being inside the pane is necessary but not sufficient, because the pane's
# screen is not the pty. tmux fills the screen from an asynchronous read of the
# pty master, while `capture-pane` reads the screen directly, so a capture taken
# the instant the provider exits can miss the very bytes it exited to print —
# and those are the diagnostic. What makes it ordered rather than merely likely
# is that the read is FIFO over one stream: a marker emitted AFTER the
# provider's last byte can only appear on the screen once everything ahead of it
# has been parsed in. So we emit one and wait for it to come back, then cut the
# capture at it. Bounded at ~0.5s, after which we take what is there — this path
# is already a failure, and a partial message beats none.
write_exit_report() {
  wer_name="$1"; wer_ec="$2"; wer_ca="$3"
  wer_mark="yaco-exit-marker-$$-${RANDOM}"
  printf '\n%s\n' "$wer_mark"
  wer_raw=""
  wer_tries=0
  while [ "$wer_tries" -lt 10 ]; do
    wer_raw=$(tmux capture-pane -p -t "${TMUX_PANE:-=$sn}" 2>/dev/null) || break
    case "$wer_raw" in *"$wer_mark"*) break ;; esac
    sleep 0.05
    wer_tries=$((wer_tries + 1))
  done
  wer_out=$(printf '%s\n' "$wer_raw" \
    | sed -e "/$wer_mark/,\$d" -e 's/[[:space:]]*$//' \
    | grep -v '^$' | tail -n 40)
  printf '%s\n%s\n%s\n' "$wer_ca" "$wer_ec" "$wer_out" > "$sd/.exit-$wer_name"
}

# Generation-scoped kill discriminator. True only when a `.killing-<handle>`
# sentinel exists AND its stored createdAt matches THIS generation — so a stale
# sentinel left by a crashed CLI cannot suppress a future same-handle crash.
# Mirrors the TS killSentinelMatches helper (kill-sentinel.ts).
kill_sentinel_matches() {
  ksm_s="$sd/.killing-$1"
  [ -f "$ksm_s" ] && [ "$(cat "$ksm_s" 2>/dev/null)" = "$2" ]
}

# Fail-closed crash tombstone — the documented narrow shell exception. Used ONLY
# when `yaco agent mark-crashed` cannot run (binary missing, PATH stripped), so a
# non-zero exit never leaves a GC-able non-crashed dead state. Writes the full
# crash invariant set (status:crashed, exitCode, statusEnteredAt; drops
# blockReason; preserves createdAt/handle/provider/...) as valid compact JSON via
# temp-file + mv, guarded by the same generation + sentinel checks as mark-crashed.
crash_fallback() {
  cf_name="$1"; cf_ec="$2"; cf_ca="$3"
  cf_file="$sd/$cf_name.json"
  [ -f "$cf_file" ] || return 0
  cf_cur=$(sed -n "s/.*\"createdAt\":\"\([^\"]*\)\".*/\1/p" "$cf_file")
  [ "$cf_cur" = "$cf_ca" ] || return 0          # reused/newer generation — leave it
  kill_sentinel_matches "$cf_name" "$cf_ca" && return 0
  cf_now="$(date -u +%Y-%m-%dT%H:%M:%S).000Z"
  cf_body=$(cat "$cf_file")
  cf_body=$(printf '%s' "$cf_body" | sed -E \
    -e 's/"blockReason":"[^"]*",?//g' \
    -e 's/"exitCode":-?[0-9]+,?//g' \
    -e 's/"statusEnteredAt":"[^"]*",?//g' \
    -e 's/"status":"[^"]*"/"status":"crashed"/' \
    -e 's/,+}/}/g' \
    -e 's/,{2,}/,/g' \
    -e 's/\{,/{/g')
  cf_body=$(printf '%s' "$cf_body" | sed -E "s/}\$/,\"exitCode\":$cf_ec,\"statusEnteredAt\":\"$cf_now\"}/")
  cf_tmp="$cf_file.$$.crash.tmp"
  printf '%s' "$cf_body" > "$cf_tmp" && mv -f "$cf_tmp" "$cf_file"
}

# True when the state file of a handle is that of THIS generation. A rename or a
# kill can give a handle of this session to another one.
owns_state() {
  [ -n "$1" ] && [ -f "$sd/$1.json" ] &&
    [ "$(sed -n "s/.*\"createdAt\":\"\([^\"]*\)\".*/\1/p" "$sd/$1.json" 2>/dev/null)" = "$created_at" ]
}

# The name that this session has now: that of its own pane while tmux has it, the
# startup handle, or where a rename moved it. Nothing when the state is gone.
own_name() {
  on_pane=""
  [ -n "$TMUX_PANE" ] && on_pane=$(tmux display-message -p -t "$TMUX_PANE" "#{session_name}" 2>/dev/null)
  for on_name in "$on_pane" "$sn" "$(cat "$sd/.renamed-$sn" 2>/dev/null)"; do
    owns_state "$on_name" && printf "%s" "$on_name" && return
  done
}

# True when nobody ended this session: the tmux server of this pane went down under
# it. bash runs the EXIT trap of a SIGHUP with code 0, so the code does not tell. A
# shutdown sends its signals in any order, so one answer is not enough. Prints "ended",
# "lost", or "unknown" when tmux neither answers nor ends.
fate() {
  f_pid="${TMUX%,*}"; f_pid="${f_pid##*,}"
  [ -n "$f_pid" ] || { echo ended; return; }
  f_answers=0
  for f_try in {1..50}; do
    if [ "$(tmux display-message -p "#{pid}" 2>/dev/null)" = "$f_pid" ]; then
      f_answers=$((f_answers + 1))
      [ "$f_answers" -ge 5 ] && { echo ended; return; }
    elif ! kill -0 "$f_pid" 2>/dev/null; then
      echo lost; return
    fi
    sleep 0.1
  done
  echo unknown
}

# The id of the conversation, if it can be the name of a file.
conversation_of() {
  sed -n "s/.*\"sessionId\":\"\([A-Za-z0-9_-]*\)\".*/\1/p" "$1" 2>/dev/null
}

trap '
  ec=$?
  trap "" HUP TERM INT
  name=$(own_name)
  id=$(conversation_of "$sd/$name.json")
  fate=ended
  if [ -n "$id" ] && ! kill_sentinel_matches "$name" "$created_at"; then fate=$(fate); fi
  # That took time, in which another session can have taken the name.
  name=$(own_name)
  if [ -n "$name" ] && [ "$fate" = lost ]; then
    # -n: a file that is there knows the open work of a restore that did not finish.
    # Then this one stays in its place, and the reconcile deletes it.
    mkdir -p -m 700 "$sd/.lost" && mv -n "$sd/$name.json" "$sd/.lost/$id.json"
  elif [ -n "$name" ] && [ "$fate" = ended ]; then
    # The breadcrumb can be that of a session that had this handle before.
    if [ "$(cat "$sd/.renamed-$sn" 2>/dev/null)" = "$name" ]; then rm -f "$sd/.renamed-$sn"; fi
    # Clean exit (0) or an intentional kill of THIS generation deletes the state.
    # Any other non-zero exit is a crash: tombstone it (fail-closed via fallback).
    # The clean-delete branch checks a generation-matched sentinel, never bare
    # file existence, so a stale sentinel cannot erase a future crash.
    if [ "$ec" = "0" ] || kill_sentinel_matches "$name" "$created_at"; then
      # First: without the state, a restore could start a lost file that is still there.
      if [ -n "$id" ]; then rm -f "${sd:?}/.lost/${id:?}.json"; fi
      rm -f "$sd/$name.json" "$sd/$name".json.*.tmp
      # A late hook can write the state again, and so can a new session of this name.
      sleep 0.3
      if owns_state "$name"; then rm -f "$sd/$name.json"; fi
    else
      write_exit_report "$name" "$ec" "$created_at"
      $YACO_BIN agent mark-crashed "$name" --exit "$ec" --created-at "$created_at" \
        || crash_fallback "$name" "$ec" "$created_at"
    fi
  fi
' EXIT
# Strip npm_config_* / npm_lifecycle_* / npm_package_* leaked when the parent
# was launched via `npm run`; nvm refuses to initialize otherwise. The tmux
# server caches its initial env, so this can persist even when the immediate
# parent already stripped them. Only valid shell names: npm also exports names
# such as `npm_package_bin_yaco-app`, which `unset` rejects.
unset $(env | awk -F= '$1 ~ /^npm_(config|lifecycle|package)_[A-Za-z0-9_]*$/{print $1}')
# Session lineage capture: export this session's handle so a child `yaco agent
# start` launched from inside the agent inherits it and records spawnedBy=agent
# with parentSession=<this handle>. Clear the one-shot web spawn marker so it
# never leaks into long-lived child environments (handle precedence already
# makes an inherited user:web harmless; clearing it is cheap env hygiene).
export YACO_AGENT_HANDLE="$sn"
unset YACO_AGENT_SPAWNED_BY
# Run the agent through a login + interactive bash so it sees the same env as
# if launched from a terminal (sources /etc/profile, ~/.profile, ~/.bashrc) —
# this is what makes SSH_AUTH_SOCK / PATH / etc behave the same in workflow
# as in a hand-opened terminal. `_` becomes $0; original args become $@.
bash -lic 'exec "$@"' _ "$@"
