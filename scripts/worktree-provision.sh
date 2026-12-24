#!/usr/bin/env bash
# Worktree provisioning — runs (cwd = worktree root) when `yaco worktree create`
# makes a fresh worktree. A git worktree does not carry the gitignored
# node_modules, so it borrows the dependencies of the main checkout.
#
# The third-party tree is shared. The workspace self-links inside it are not: npm
# writes them relative (`yaco-cli -> ../cli`), and a relative symlink resolves
# against its physical location. One link to the whole node_modules thus resolves
# each workspace package to the MAIN checkout's source, on a different branch.
#
# So node_modules is MIRRORED: a real directory with one link for each entry of
# main's tree, and `.bin` rebuilt one level down. A symlink is copied verbatim,
# which re-anchors the relative ones inside this worktree:
#
#   .bin/vitest -> ../vitest/vitest.mjs   ->  <wt>/node_modules/vitest -> main's
#   .bin/yaco   -> ../yaco-cli/bin/...    ->  <wt>/node_modules/yaco-cli -> <wt>/cli
#   yaco-cli    -> ../cli                 ->  <wt>/cli
#
# The mirror is a snapshot. After an install in main, run this script again in the
# worktree. It deletes symlinks only, thus it cannot reach into the shared tree.
#
#   worktree-provision.sh [<worktree path>]   provision, then self-check
#   worktree-provision.sh --check             self-check an existing worktree only
set -euo pipefail
shopt -s nullglob dotglob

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

# A scope directory is one link into main's tree: a link for `@scope/name` would be
# written through it, into main.
if grep -q '^@' <<<"$workspaces"; then
  say "a workspace package has a scoped name, which this script does not support"
  exit 1
fi

# mirror <src node_modules> <dst node_modules> : replace the links in <dst> with
# one for each entry of <src>. A real entry in <dst> belongs to the worktree and stays.
mirror() {
  local entry dst
  if [ -L "$2" ]; then rm "$2"; fi
  mkdir -p "$2"
  find "$2" -maxdepth 1 -type l -delete
  for entry in "$1"/*; do
    dst="$2/${entry##*/}"
    if [ "${entry##*/}" = .bin ]; then
      mirror "$entry" "$dst"
    elif [ -e "$dst" ]; then
      continue
    elif [ -L "$entry" ]; then
      cp -P "$entry" "$dst"
    else
      ln -s "$entry" "$dst"
    fi
  done
}

if [ "${1:-}" != "--check" ]; then
  if [ ! -d "$main/node_modules" ]; then
    say "WARNING $main/node_modules does not exist, so there are no dependencies to share."
    say "Run 'npm install' in $main, then run this script again here."
    exit 0
  fi
  mirror "$main/node_modules" "$wt/node_modules"
  while IFS=$'\t' read -r name dir; do
    # The dependencies that npm could not hoist. Also when only the worktree has
    # them: links that main dropped must go.
    if [ -d "$main/$dir/node_modules" ] || [ -d "$wt/$dir/node_modules" ]; then
      mirror "$main/$dir/node_modules" "$wt/$dir/node_modules"
    fi
    # A package that exists only on this branch has no link in main.
    [ -e "$wt/node_modules/$name" ] || ln -sfn "$wt/$dir" "$wt/node_modules/$name"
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
echo "worktree-provision: ✓ every workspace package resolves inside $wt"
