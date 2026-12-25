#!/usr/bin/env bash
# Worktree provisioning — runs (cwd = worktree root) when `yaco worktree create`
# makes a fresh worktree. A git worktree does not carry the gitignored
# node_modules, so it borrows the dependencies of the main checkout.
#
# Each folder is a real one and each file is a hard link (macOS: an APFS clone). npm
# deletes and renames, it does not write into a file, thus an install here changes
# only this worktree. Links to folders are not safe: npm goes through them and
# deletes packages of the main checkout.
#
# npm writes the workspace links relative (`yaco-cli -> ../cli`), thus here they
# point into this worktree.
#
# This is a snapshot. After an install in main, run this script again: it replaces
# each node_modules of the worktree.
#
#   worktree-provision.sh [<worktree path>]   provision, then self-check
#   worktree-provision.sh --check             self-check an existing worktree only
set -euo pipefail
shopt -s nullglob

say() { echo "worktree-provision: $*" >&2; }

# Main checkout = the first entry of `git worktree list`. Both paths are physical:
# through a symlinked alias, a logical path would hide that they are the same.
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
main="$(cd "$main" && pwd -P)"
wt="$(pwd -P)"
if [ "$main" = "$wt" ]; then
  say "this is the main checkout; skipping"
  exit 0
fi

# The workspace packages of THIS worktree, one "<name>\t<dir>" per line.
workspaces="$(node -e '
  const { existsSync, globSync, readFileSync } = require("node:fs");
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  for (const dir of globSync(read("package.json").workspaces))
    if (existsSync(dir + "/package.json")) console.log(read(dir + "/package.json").name + "\t" + dir);
')"

# share <dir> : replace <dir>/node_modules of the worktree with main's.
share() {
  local src="$main/$1/node_modules" dst="$wt/$1/node_modules"
  # Tools write in place into the npm record and the caches (.vite, .tmp): `*` skips them.
  local entries=("$src"/*)
  if [ -d "$src/.bin" ]; then entries+=("$src/.bin"); fi
  rm -rf "$dst"
  [ "${#entries[@]}" -gt 0 ] || return 0
  mkdir "$dst"
  if [ "$(uname)" = Darwin ]; then /bin/cp -Rpc "${entries[@]}" "$dst/"; else cp -al "${entries[@]}" "$dst/"; fi
  if [ -f "$src/.package-lock.json" ]; then cp -p "$src/.package-lock.json" "$dst/"; fi
}

if [ "${1:-}" != "--check" ]; then
  if [ ! -d "$main/node_modules" ]; then
    say "WARNING $main/node_modules does not exist, so there are no dependencies to share."
    say "Run 'npm install' in $main, then run this script again here."
    exit 0
  fi
  share .
  while IFS=$'\t' read -r name dir; do
    share "$dir" # the dependencies that npm could not hoist
    # A package that exists only on this branch has no link in main.
    if [ ! -e "$wt/node_modules/$name" ]; then
      mkdir -p "$(dirname "$wt/node_modules/$name")"
      ln -sfn "$wt/$dir" "$wt/node_modules/$name"
    fi
  done <<<"$workspaces"
fi

bad=0
while IFS=$'\t' read -r name dir; do
  found="$(realpath "$wt/node_modules/$name" 2>/dev/null || echo nothing)"
  if [ "$found" != "$wt/$dir" ]; then
    say "✗ $name resolves to $found, not to $wt/$dir"
    bad=1
  fi
done <<<"$workspaces"
if [ "$bad" = 1 ]; then
  say "FAILED — tests run here would validate another checkout's source."
  exit 1
fi

# into_main <dir> : print the links in <dir>/node_modules that lead out of this
# worktree into the main checkout, as the layout before the hard links had them.
into_main() {
  find "$wt/$1/node_modules" -maxdepth 2 -type l -exec realpath {} + 2>/dev/null |
    MAIN="$main/" WT="$wt/" awk 'index($0, ENVIRON["MAIN"]) == 1 && index($0, ENVIRON["WT"]) != 1' || true
}
shared="$(into_main .; while IFS=$'\t' read -r name dir; do into_main "$dir"; done <<<"$workspaces")"
if [ -n "$shared" ]; then
  say "FAILED — $(wc -l <<<"$shared" | tr -d ' ') links lead into $main, where an npm install here would do damage."
  say "Run this script without --check to replace them."
  exit 1
fi
echo "worktree-provision: ✓ every workspace package resolves inside $wt"
