#!/usr/bin/env bash
# Hermetic test for scripts/worktree-provision.sh — builds a throwaway npm
# workspaces repo under a mktemp root, hand-builds the node_modules layout npm
# would produce (no network, no install), adds a git worktree, runs the real
# provisioning script, and asks the real Node resolver where each import lands.
#
# The property under test is which PHYSICAL file a worktree's import resolves to:
# always one in its own checkout. And that nothing npm does there reaches main.
#
# Run: bash scripts/worktree-provision.test.sh
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
provision_src="$here/worktree-provision.sh"

root="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$root"' EXIT
pass=0
fail=0

# in_root <path> : abort the entire test unless <path> is under the temp root.
# Hard safety rail — no fixture op may mutate a real checkout, however a path
# computation goes wrong. This test's subject unlinks node_modules entries.
in_root() {
  case "$1" in
  "$root"/*) : ;;
  *)
    echo "FATAL test bug: target '$1' is outside test root '$root' — aborting" >&2
    exit 99
    ;;
  esac
}

# --------------------------------------------------------------------------
# Fixture
# --------------------------------------------------------------------------

# write <path> <body> : create a file under the temp root, parents included.
write() {
  in_root "$1"
  mkdir -p "$(dirname "$1")"
  printf '%s\n' "$2" >"$1"
}

# mk_repo [--no-deps] : print a fresh "main checkout" — an npm workspaces repo
# with the node_modules layout npm builds for it (workspace self-links relative,
# third-party real, `.bin` shims relative), committed to git.
mk_repo() {
  local d
  d="$(mktemp -d "$root/repo.XXXXXX")"
  in_root "$d"

  write "$d/package.json" '{"name":"fx","private":true,"workspaces":["cli","app/server","packages/*"]}'
  write "$d/.gitignore" 'node_modules'
  write "$d/cli/package.json" '{"name":"fx-cli","version":"1.0.0","bin":{"fx":"./bin/fx.mjs"},"exports":{"./core":{"development":"./src/core.ts","default":"./dist/core.js"}}}'
  write "$d/cli/src/core.ts" 'export const WHO = "cli"'
  write "$d/cli/bin/fx.mjs" 'console.log("fx")'
  # No `exports`, no `main` — an application workspace, like app/server here.
  write "$d/app/server/package.json" '{"name":"fx-app","version":"1.0.0"}'
  write "$d/app/server/src/index.js" 'export const WHO = "app"'
  # A `main` pointing into an unbuilt dist/, the state of a fresh worktree.
  write "$d/packages/tr/package.json" '{"name":"fx-tr","version":"1.0.0","main":"./dist/index.js"}'
  write "$d/packages/tr/src/index.ts" 'export const WHO = "tr"'
  mkdir -p "$d/scripts"
  cp "$provision_src" "$d/scripts/worktree-provision.sh"

  if [ "${1:-}" != "--no-deps" ]; then
    mkdir -p "$d/node_modules/.bin"
    ln -s ../cli "$d/node_modules/fx-cli"
    ln -s ../app/server "$d/node_modules/fx-app"
    ln -s ../packages/tr "$d/node_modules/fx-tr"
    # A scope is shared whole.
    write "$d/node_modules/@types/node/package.json" '{"name":"@types/node","version":"1.0.0"}'
    write "$d/node_modules/leftpad/package.json" '{"name":"leftpad","version":"1.0.0","main":"./index.js"}'
    write "$d/node_modules/leftpad/index.js" 'export const WHO = "leftpad"'
    write "$d/node_modules/leftpad/cli.js" 'console.log("leftpad")'
    ln -s ../leftpad/cli.js "$d/node_modules/.bin/leftpad"
    ln -s ../fx-cli/bin/fx.mjs "$d/node_modules/.bin/fx"
    write "$d/node_modules/.package-lock.json" '{"lockfileVersion":3,"packages":{}}'
    write "$d/node_modules/.vite/deps/marker" 'cache'
    # A dep npm could not hoist, in a workspace's own nested tree.
    write "$d/cli/node_modules/@types/deep/package.json" '{"name":"@types/deep","version":"1.0.0"}'
  fi

  git -C "$d" init -q
  git -C "$d" config user.email t@t
  git -C "$d" config user.name t
  git -C "$d" add -A
  git -C "$d" commit -qm seed
  echo "$d"
}

# mk_wt <repo> : print a fresh git worktree of <repo>, NOT yet provisioned.
mk_wt() {
  local repo="$1" wt
  in_root "$repo"
  wt="$(mktemp -d "$repo/wt.XXXXXX")"
  rmdir "$wt"
  git -C "$repo" worktree add -q -b "b$(basename "$wt")" "$wt" >/dev/null 2>&1
  (cd "$wt" && pwd -P)
}

# provision <worktree> [args...] : run the real script the way create.ts does —
# cwd = worktree, worktree path as $1. Prints combined output; returns its code.
provision() {
  local wt="$1"
  shift
  in_root "$wt"
  (cd "$wt" && bash scripts/worktree-provision.sh "${@:-$wt}" 2>&1)
}

# phys <path> : <path> with every symlink component resolved, whether or not the
# leaf exists — a fresh worktree has no `dist/` built, and the answer for an
# unbuilt target must still name the checkout it came from. Written out here
# rather than reused from the subject: a test that borrows the subject's
# canonicalization cannot catch a bug in it.
phys() {
  local p="$1" tail="" up
  while [ ! -e "$p" ]; do
    up="$(dirname "$p")"
    [ "$up" != "$p" ] || break
    tail="/$(basename "$p")$tail"
    p="$up"
  done
  if [ -d "$p" ]; then
    printf '%s%s' "$(cd "$p" && pwd -P)" "$tail"
  else
    printf '%s/%s%s' "$(cd "$(dirname "$p")" && pwd -P)" "$(basename "$p")" "$tail"
  fi
}

# resolve_from <dir> <specifier> : which physical file the real Node resolver
# would load for <specifier> when imported from <dir>, as a path — the resolver
# answers with a URL, which percent-encodes anything a path may legally contain.
resolve_from() {
  local answer
  answer="$(cd "$1" && WP_S="$2" node --input-type=module -e \
    'import{fileURLToPath}from"node:url";
     try{const u=import.meta.resolve(process.env.WP_S);
       process.stdout.write(u.startsWith("file:")?fileURLToPath(u):u)}
     catch(e){process.stdout.write("ERR:"+(e.code??e.message))}')"
  case "$answer" in
  /*) phys "$answer" ;;
  *) printf '%s' "$answer" ;;
  esac
}

# fp <var> <dir> : capture the shape of a tree — entry kind, path, link target —
# into <var>, for the no-damage and idempotency assertions. Node rather than
# `find -printf`, which is GNU-only: under a BSD find this printed nothing, and
# the two assertions that compare a tree before and after compared one empty
# string to another and reported themselves as passing. A fingerprint that
# cannot be taken aborts the run instead of quietly agreeing with itself.
fp() {
  local out
  out="$(FP_DIR="$2" node -e '
    const { readdirSync, lstatSync, readlinkSync } = require("node:fs");
    const { join, relative } = require("node:path");
    const root = process.env.FP_DIR;
    const rows = [];
    const walk = (dir, depth) => {
      for (const e of readdirSync(dir).sort()) {
        const full = join(dir, e);
        const st = lstatSync(full);
        const kind = st.isSymbolicLink() ? "l" : st.isDirectory() ? "d" : "f";
        rows.push([kind, relative(root, full), kind === "l" ? readlinkSync(full) : ""].join(" "));
        if (kind === "d" && depth > 1) walk(full, depth - 1);
      }
    };
    walk(root, 3);
    process.stdout.write(rows.join("\n"));
  ')" || {
    echo "FATAL test bug: could not fingerprint '$2' — aborting" >&2
    exit 98
  }
  [ -n "$out" ] || {
    echo "FATAL test bug: fingerprint of '$2' is empty — aborting" >&2
    exit 98
  }
  printf -v "$1" '%s' "$out"
}

# --------------------------------------------------------------------------
# Assertions
# --------------------------------------------------------------------------
ok() {
  echo "ok   - $1"
  pass=$((pass + 1))
}
no() {
  echo "FAIL - $1"
  shift
  local line
  for line in "$@"; do echo "         $line"; done
  fail=$((fail + 1))
}
assert_prefix() { # <label> <prefix> <got>
  case "$3" in
  "$2"*) ok "$1" ;;
  *) no "$1" "want prefix: $2" "got:         $3" ;;
  esac
}
assert_eq() { # <label> <want> <got>
  if [ "$2" = "$3" ]; then ok "$1"; else no "$1" "want: $2" "got:  $3"; fi
}
assert_contains() { # <label> <needle> <haystack>
  case "$3" in
  *"$2"*) ok "$1" ;;
  *) no "$1" "want to contain: $2" "got:             $3" ;;
  esac
}

# --------------------------------------------------------------------------
# 1. A freshly provisioned worktree resolves workspace packages inside itself
#    and third-party packages too.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
wt="$(mk_wt "$repo")"
fp before "$repo/node_modules"
out="$(provision "$wt")"
rc=$?
assert_eq "provision exits 0" 0 "$rc"
assert_contains "provision reports the self-check passed" "every workspace package resolves inside" "$out"

for probe in . cli app/server packages/tr; do
  for spec in fx-cli/core fx-app/package.json fx-tr/package.json; do
    assert_prefix "$spec from $probe resolves inside the worktree" \
      "$wt/" "$(resolve_from "$wt/$probe" "$spec")"
  done
done

# The unbuilt cases: an `exports` subpath whose dist/ does not exist yet, and a
# package with no entry point at all. Both are how a fresh worktree really looks.
assert_eq "fx-cli/core resolves to the worktree's own cli" \
  "$wt/cli/dist/core.js" "$(resolve_from "$wt/app/server" fx-cli/core)"
assert_eq "an entry-pointless workspace resolves to the worktree's own copy" \
  "$wt/app/server/package.json" "$(resolve_from "$wt/cli" fx-app/package.json)"
assert_eq "a workspace with an unbuilt main resolves to the worktree's own copy" \
  "$wt/packages/tr/package.json" "$(resolve_from "$wt/app/server" fx-tr/package.json)"
assert_eq "third-party resolves inside the worktree" \
  "$wt/node_modules/leftpad/index.js" "$(resolve_from "$wt/app/server" leftpad)"

# --------------------------------------------------------------------------
# 2. .bin coherence — a workspace-owned shim points into the worktree, a
#    third-party shim too, both via the same verbatim relative target npm wrote.
# --------------------------------------------------------------------------
assert_eq "node_modules is a real directory, not a link" "" "$(readlink "$wt/node_modules")"
assert_eq ".bin/fx (workspace-owned) runs the worktree's cli" \
  "$wt/cli/bin/fx.mjs" "$(realpath "$wt/node_modules/.bin/fx")"
assert_eq ".bin/leftpad (third-party) runs the worktree's copy" \
  "$wt/node_modules/leftpad/cli.js" "$(realpath "$wt/node_modules/.bin/leftpad")"

# --------------------------------------------------------------------------
# 3. No folder is a link into main. What tools write in place is not shared: the
#    record of npm is a copy, a cache is not there.
# --------------------------------------------------------------------------
assert_eq "hidden lockfile reads identically" \
  "$(cat "$repo/node_modules/.package-lock.json")" "$(cat "$wt/node_modules/.package-lock.json")"
assert_eq "a cache is not shared" no "$([ -e "$wt/node_modules/.vite" ] && echo yes || echo no)"
assert_eq "a package in a scope is in the worktree" \
  "$wt/node_modules/@types/node" "$(realpath "$wt/node_modules/@types/node")"
assert_eq "a workspace's own nested tree is there too" \
  "$wt/cli/node_modules/@types/deep" "$(realpath "$wt/cli/node_modules/@types/deep")"

# --------------------------------------------------------------------------
# 4. The main checkout's tree is not modified: not by the script, and not by what
#    npm does in the worktree, which is to rename, delete, and write its record.
# --------------------------------------------------------------------------
fp after "$repo/node_modules"
assert_eq "main's node_modules has the same shape" "$before" "$after"

record="$(cat "$repo/node_modules/.package-lock.json")"
in_root "$wt"
mv "$wt/node_modules/@types/node" "$wt/node_modules/@types/.node-retired"
rm -rf "$wt/node_modules/@types/.node-retired" "$wt/node_modules/leftpad/"* "$wt/cli/node_modules/@types/"*
echo changed >"$wt/node_modules/.package-lock.json"
fp after "$repo/node_modules"
assert_eq "an install in the worktree leaves main's packages alone" "$before" "$after"
assert_eq "and main's nested ones" yes \
  "$([ -e "$repo/cli/node_modules/@types/deep/package.json" ] && echo yes || echo no)"
assert_eq "and main's record" "$record" "$(cat "$repo/node_modules/.package-lock.json")"
provision "$wt" >/dev/null
assert_eq "the script repairs the worktree" "$wt/node_modules/leftpad/index.js" \
  "$(resolve_from "$wt/app/server" leftpad)"

# --------------------------------------------------------------------------
# 5. Idempotent: re-running changes nothing and still passes.
# --------------------------------------------------------------------------
fp snapshot "$wt/node_modules"
out="$(provision "$wt")"
rc=$?
assert_eq "second run exits 0" 0 "$rc"
fp snapshot2 "$wt/node_modules"
assert_eq "second run gives the same tree" "$snapshot" "$snapshot2"

# --------------------------------------------------------------------------
# 6. Repairs the old layouts, which had links into main, and main stays whole.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
wt="$(mk_wt "$repo")"
in_root "$wt"
ln -s "$repo/node_modules" "$wt/node_modules"
assert_prefix "old layout resolves to the MAIN checkout (the defect)" \
  "$repo/" "$(resolve_from "$wt/app/server" fx-cli/core)"
out="$(provision "$wt")"
rc=$?
assert_eq "re-provisioning an old-layout worktree exits 0" 0 "$rc"
assert_prefix "old layout is repaired in place" \
  "$wt/" "$(resolve_from "$wt/app/server" fx-cli/core)"
fp before "$repo/node_modules"
in_root "$wt"
rm -rf "$wt/node_modules/@types" "$wt/node_modules/leftpad"
ln -s "$repo/node_modules/@types" "$repo/node_modules/leftpad" "$wt/node_modules/"
out="$(provision "$wt" --check)"
rc=$?
assert_eq "--check refuses links into main" 1 "$rc"
assert_contains "and says why" "links lead into $repo" "$out"
provision "$wt" >/dev/null
assert_eq "a link to a scope of main is replaced" \
  "$wt/node_modules/@types" "$(realpath "$wt/node_modules/@types")"
fp after "$repo/node_modules"
assert_eq "and main is unchanged" "$before" "$after"

# --------------------------------------------------------------------------
# 7. --check fails loudly, naming the package and where it wrongly resolved.
# --------------------------------------------------------------------------
in_root "$wt"
rm -f "$wt/node_modules/fx-cli" "$wt/node_modules/fx-app"
ln -s "$repo/cli" "$wt/node_modules/fx-cli"
ln -s "$repo/app/server" "$wt/node_modules/fx-app"
out="$(cd "$wt" && bash scripts/worktree-provision.sh --check 2>&1)"
rc=$?
assert_eq "--check on a wrongly linked worktree exits non-zero" 1 "$rc"
assert_contains "--check names each package" "fx-cli resolves" "$out"
assert_contains "--check names where it resolved" "fx-app resolves to $repo/app/server" "$out"
assert_contains "--check says what that costs" "would validate another checkout" "$out"
assert_eq "--check does not repair" \
  "$repo/cli/dist/core.js" "$(resolve_from "$wt/app/server" fx-cli/core)"

# --------------------------------------------------------------------------
# 8. Nothing to share -> warn loudly, exit 0. A missing install in the main
#    checkout is the user's to fix; it is not a reason to fail worktree creation.
# --------------------------------------------------------------------------
repo="$(mk_repo --no-deps)"
wt="$(mk_wt "$repo")"
out="$(provision "$wt")"
rc=$?
assert_eq "no main node_modules -> exit 0" 0 "$rc"
assert_contains "no main node_modules -> warns" "WARNING" "$out"
assert_contains "no main node_modules -> says how to fix it" "npm install" "$out"

# --------------------------------------------------------------------------
# 9. Run from the main checkout itself -> skip, do not mirror onto itself.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
fp before "$repo/node_modules"
out="$(cd "$repo" && bash scripts/worktree-provision.sh "$repo" 2>&1)"
rc=$?
assert_eq "run in the main checkout exits 0" 0 "$rc"
assert_contains "run in the main checkout skips" "skipping" "$out"
fp after "$repo/node_modules"
assert_eq "run in the main checkout changes nothing" "$before" "$after"

# --------------------------------------------------------------------------
# 10. Reached through a symlinked alias of the main checkout, the same guard has
#     to hold — a logical cwd that does not match git's physical path would
#     otherwise mirror the main install onto itself, unlinking as it went.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
in_root "$root/main-alias"
ln -s "$repo" "$root/main-alias"
fp before "$repo/node_modules"
out="$(cd "$root/main-alias" && bash scripts/worktree-provision.sh 2>&1)"
rc=$?
assert_eq "run through an alias of the main checkout exits 0" 0 "$rc"
assert_contains "run through an alias skips" "skipping" "$out"
fp after "$repo/node_modules"
assert_eq "run through an alias changes nothing" "$before" "$after"

# --------------------------------------------------------------------------
# 11. A refresh is a mirror, not an accumulation: a dependency main no longer
#     has must not survive in the worktree, where it would go on being imported.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
wt="$(mk_wt "$repo")"
provision "$wt" >/dev/null
in_root "$repo/node_modules/leftpad"
mv "$repo/node_modules/leftpad" "$repo/leftpad-removed"
rm -f "$repo/node_modules/.bin/leftpad"
# npm hoisted the nested dependency away too.
in_root "$repo/cli/node_modules"
mv "$repo/cli/node_modules" "$repo/cli-nested-removed"
out="$(provision "$wt")"
rc=$?
assert_eq "refresh after a dependency was removed exits 0" 0 "$rc"
assert_eq "the removed dependency is gone from the worktree" no \
  "$([ -e "$wt/node_modules/leftpad" ] && echo yes || echo no)"
assert_eq "its .bin shim is gone too" "" "$(readlink "$wt/node_modules/.bin/leftpad" || true)"
assert_eq "a dependency main still has is there" yes \
  "$([ -e "$wt/node_modules/@types/node" ] && echo yes || echo no)"
assert_eq "a nested tree that main dropped is gone" no \
  "$([ -e "$wt/cli/node_modules" ] && echo yes || echo no)"

# --------------------------------------------------------------------------
# 12. A workspace directory containing a space is one workspace, not two.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
write "$repo/packages/two words/package.json" '{"name":"fx-spaced","version":"1.0.0"}'
git -C "$repo" add -A
git -C "$repo" commit -qm spaced
in_root "$repo/node_modules/fx-spaced"
ln -s "../packages/two words" "$repo/node_modules/fx-spaced"
wt="$(mk_wt "$repo")"
out="$(provision "$wt")"
rc=$?
assert_eq "a workspace path with a space provisions cleanly" 0 "$rc"
assert_eq "and resolves to its own directory, unsplit" \
  "$wt/packages/two words/package.json" \
  "$(resolve_from "$wt/app/server" fx-spaced/package.json)"

# --------------------------------------------------------------------------
# 13. A workspace package that exists only on the branch has no link in main.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
wt="$(mk_wt "$repo")"
write "$wt/packages/new/package.json" '{"name":"fx-new","version":"1.0.0"}'
out="$(provision "$wt")"
rc=$?
assert_eq "a package only on the branch provisions cleanly" 0 "$rc"
assert_eq "and resolves to the worktree" "$wt/packages/new/package.json" \
  "$(resolve_from "$wt/app/server" fx-new/package.json)"

# --------------------------------------------------------------------------
# 14. A scoped name on the branch: its link goes into the worktree's own scope
#     directory, not into main's.
# --------------------------------------------------------------------------
repo="$(mk_repo)"
wt="$(mk_wt "$repo")"
write "$wt/packages/scoped/package.json" '{"name":"@types/scoped","version":"1.0.0"}'
fp before "$repo/node_modules"
out="$(provision "$wt")"
rc=$?
assert_eq "a scoped workspace name provisions cleanly" 0 "$rc"
assert_eq "and resolves to the worktree" "$wt/packages/scoped" \
  "$(realpath "$wt/node_modules/@types/scoped")"
fp after "$repo/node_modules"
assert_eq "main's tree is untouched" "$before" "$after"

echo
echo "passed=$pass failed=$fail"
[ "$fail" = 0 ]
