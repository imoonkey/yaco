#!/usr/bin/env bash
# readme-pictures.sh <folder>: scale and compress the pictures of readme.spec.ts into doc/assets.
set -euo pipefail
src=${1:?usage: readme-pictures.sh <folder>}
out=$(cd "$(dirname "$0")/.." && pwd)/doc/assets
for theme in light dark; do
  for size in hero:1600 agent-tree:1300 tasks:1200 gantt:1200 markdown:1200 worktrees:600 notifications:600 mobile:500; do
    name=${size%:*}
    magick "$src/$name-$theme.png" -resize "${size#*:}x" -colors 256 "PNG8:$out/$name-$theme.png"
  done
  # The first second is the load of the page.
  ffmpeg -v error -y -ss 1.5 -i "$src/walkthrough-$theme.webm" -vf "fps=8,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=diff_mode=rectangle:dither=none" "$out/walkthrough-$theme.gif"
done
du -sh "$out"
