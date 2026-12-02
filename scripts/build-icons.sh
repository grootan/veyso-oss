#!/usr/bin/env bash
#
# Renders the extension's PNG icons from their SVG sources.
#
# The PNGs are what Chrome loads, but the SVGs are the artwork: keeping both in
# the repo means the icon can be adjusted without redrawing it, and a reviewer
# can see what the mark is made of.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$root/apps/extension/icon"

command -v rsvg-convert >/dev/null || {
  echo "rsvg-convert is required (brew install librsvg)" >&2
  exit 1
}

# 128 is the store listing and 48 the extensions page; both come from the master.
for size in 128 48; do
  rsvg-convert -w "$size" -h "$size" "$dir/icon.svg" -o "$dir/$size.png"
  echo "  wrote $size.png"
done

# 16 has its own artwork — see the comment in icon-16.svg.
rsvg-convert -w 16 -h 16 "$dir/icon-16.svg" -o "$dir/16.png"
echo "  wrote 16.png"
