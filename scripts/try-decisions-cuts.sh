#!/usr/bin/env bash
# Compares what OpenAI's Decisions API and the current cut method would cut
# from one raw recording.
#
#   scripts/try-decisions-cuts.sh recording.mp4 [--out dir] [--threshold 0.5] [--no-vision] [--frames]
#
# --frames also runs the worker's frame-based method: one frame a second to
# Decisions. About $0.01 a minute of recording.
#
# Transcribes it with Whisper, finds every stretch of 2s or more with nothing
# said, describes the screen with Gemini when GEMINI_API_KEY is set, then asks
# both Decisions and the worker's current cut provider (CUT_PROVIDER, or Claude
# by default) about the same stretches. Writes cut-report-<name>/report.md
# beside you: every stretch, both verdicts, and a frame to check them against.
#
# Needs ffmpeg and OPENAI_API_KEY; ANTHROPIC_API_KEY for the current method.
# Keys are read from the repository's .env when they are not already set.
set -euo pipefail

if [ $# -lt 1 ] || [ ! -f "$1" ]; then
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
video="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
shift

command -v ffmpeg >/dev/null || { echo "ffmpeg is not installed" >&2; exit 1; }

# Only what is not already in the environment, so an exported key wins.
if [ -f "$root/.env" ]; then
  while IFS='=' read -r key value; do
    case "$key" in OPENAI_API_KEY|GEMINI_API_KEY|GEMINI_MODEL|ANTHROPIC_API_KEY|ANTHROPIC_MODEL|SCRIPT_MODEL|CUT_PROVIDER|CUT_MODEL|CUT_DECISION_THRESHOLD) ;; *) continue ;; esac
    [ -n "$value" ] && [ -z "${!key:-}" ] && export "$key=$value"
  done < <(grep -E '^[A-Z_]+=' "$root/.env")
fi

: "${OPENAI_API_KEY:?Set OPENAI_API_KEY (in your shell or in .env)}"

# The report lands where you ran this from, not inside apps/cli.
args=("$video")
out_given=false
while [ $# -gt 0 ]; do
  if [ "$1" = "--out" ]; then
    out_given=true
    args+=("--out" "$(mkdir -p "$2" && cd "$2" && pwd)")
    shift 2
  else
    args+=("$1")
    shift
  fi
done
if [ "$out_given" = false ]; then
  name="$(basename "$video")"
  args+=("--out" "$PWD/cut-report-${name%.*}")
fi

cd "$root/apps/cli"
exec pnpm exec tsx src/try-decisions-cuts.ts "${args[@]}"
