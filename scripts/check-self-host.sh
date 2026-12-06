#!/usr/bin/env bash
# Fails if anything from the hosted service (accounts, billing, email, the
# hosted app's addresses) has crept back into the repository.
#
#   scripts/check-self-host.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PATTERN='propelauth|stripe|RESEND_API_KEY|EMAIL_FROM|VEYSO_AUTH_METHODS|app\.veyso\.io|veyso-web\.fly\.dev'

# Tracked files only: that is what a fresh clone contains, and it keeps local
# scratch (.env, .playwright-mcp, build output) out of the check.
# git grep exits 1 for "no match" and 2 or more for a real error; only the
# first is fine.
status=0
hits=$(git grep -InEi "$PATTERN" -- . \
  ':(exclude).superpowers') || status=$?
if [ "$status" -ge 2 ]; then
  echo "check-self-host: git grep failed (exit $status)" >&2
  exit "$status"
fi

# Allowed, each for a stated reason. Paths are matched from the repo root.
#  - CHANGELOG.md and this script name the removed things on purpose.
#  - tests listed below assert the removed things are gone, or use Stripe as a
#    sample third-party brand in fixtures.
#  - brand-scrape.ts and brand.ts mention Stripe's homepage as a real-world
#    example in comments about scraping.
#  - apps/site/src/legal: the legal copy still describes the hosted service,
#    and is rewritten with the site's redesign.
filtered=$(printf '%s\n' "$hits" | grep -vE \
  -e '^(CHANGELOG\.md|scripts/check-self-host\.sh):' \
  -e '^tests/(web-open\.test\.tsx|open-mode\.test\.ts|no-billing-routes\.test\.ts|player-bundle\.test\.ts|launch-template\.test\.ts|launch-screen\.test\.ts|site-banned\.ts):' \
  -e '^(packages/core/src/brand-scrape\.ts|apps/api/src/routes/brand\.ts):' \
  -e '^apps/site/src/legal/' \
  || true)

if [ -n "$filtered" ]; then
  echo "Hosted-service leftovers found:" >&2
  echo "$filtered" >&2
  exit 1
fi
echo "check-self-host: clean"
