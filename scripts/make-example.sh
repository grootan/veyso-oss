#!/usr/bin/env bash
# Generates examples/input.mp4 — a synthetic "screen recording" used by the
# end-to-end example. Media is generated rather than committed so the repository
# stays free of binary blobs.
set -euo pipefail

out="$(cd "$(dirname "$0")/.." && pwd)/examples/input.mp4"
mkdir -p "$(dirname "$out")"

ffmpeg -y -hide_banner -loglevel error \
  -f lavfi -i "testsrc=size=1280x720:rate=30:duration=20" \
  -f lavfi -i "sine=frequency=220:duration=20" \
  -vf "drawtext=text='Dashboard':fontcolor=white:fontsize=48:x=60:y=60,\
drawbox=x=760:y=120:w=240:h=64:color=cyan@0.8:t=fill,\
drawbox=x=300:y=380:w=420:h=56:color=white@0.35:t=fill" \
  -c:v libx264 -pix_fmt yuv420p -preset veryfast \
  -c:a aac -shortest \
  "$out"

echo "wrote $out"
