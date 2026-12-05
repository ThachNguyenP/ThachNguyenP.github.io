#!/usr/bin/env bash
# Turn any image into a post cover and point the post at it.
#
#   bin/make_cover.sh <image> <post-number> [name]
#   bin/make_cover.sh ~/Downloads/gemini.webp 262          # -> post_262/<current name>.jpg
#   bin/make_cover.sh ~/Downloads/gemini.webp 300 deploy   # -> post_300/deploy.jpg
#
# Steps:
#   1. centre-crop to 16:9 (the ratio of the cards and featured images),
#   2. shrink to at most 1920px wide (never upscale), strip metadata,
#   3. save as progressive JPEG q82 in assets/images/post_N/<name>.jpg
#      (JPEG so link previews on Facebook/Zalo work; readers get the WebP thumbs),
#   4. set `image:` in the post's front matter,
#   5. run bin/make_thumbs.sh for the 800px and 1600px WebP files.
#
# <name> defaults to the file name of the post's current cover, else "cover".
# The old cover file is left in place; the script tells you if it is now unused.
# Requires ImageMagick 7.
set -euo pipefail
cd "$(dirname "$0")/.."

[ $# -ge 2 ] || { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
src=$1 num=$2 name=${3:-}
[ -f "$src" ] || { echo "no such image: $src" >&2; exit 1; }

post=$(grep -l -E "^title: *\"?$num\. " _posts/*.md | head -1 || true)
[ -n "$post" ] || { echo "no post titled \"$num. ...\" in _posts/" >&2; exit 1; }

old=$(sed -nE 's/^image: *//p' "$post" | head -1 | sed -E 's/[[:space:]]+$//')
if [ -z "$name" ]; then
  case "$old" in
    assets/images/post_$num/*) name=$(basename "${old%.*}") ;;
    *) name=cover ;;
  esac
fi

dir="assets/images/post_$num"
out="$dir/$name.jpg"
mkdir -p "$dir"

# Crop the largest centred 16:9 box, then shrink if wider than 1920px.
read -r w h < <(magick identify -format "%w %h\n" "${src}[0]")
if [ $((w * 9)) -gt $((h * 16)) ]; then cw=$((h * 16 / 9)); ch=$h; else cw=$w; ch=$((w * 9 / 16)); fi
magick "${src}[0]" -gravity center -crop "${cw}x${ch}+0+0" +repage \
  -resize "1920x>" -strip -sampling-factor 4:2:0 -interlace JPEG -quality 82 "$out"

if grep -q "^image:" "$post"; then
  sed -i '' -E "s#^image:.*#image: $out#" "$post"
else
  # insert just before the closing --- of the front matter
  awk -v line="image: $out" 'NR>1 && !done && /^---/ {print line; done=1} {print}' "$post" > "$post.tmp"
  mv "$post.tmp" "$post"
fi

# Remove stale thumbs so make_thumbs regenerates them for the new file.
rm -f "assets/thumbs/post_$num/$name.webp" "assets/thumbs/post_$num/$name.cover.webp"
bin/make_thumbs.sh

echo "cover:  $out ($(magick identify -format '%wx%h' "$out"), $(($(stat -f %z "$out") / 1024)) KB)"
echo "post:   $post"
if [ -n "$old" ] && [ "$old" != "$out" ] && [ -f "$old" ] && ! grep -rqF "$old" _posts; then
  echo "note:   $old is no longer used by any post"
fi
