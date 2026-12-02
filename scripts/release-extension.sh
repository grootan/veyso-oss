#!/usr/bin/env bash
#
# Cuts a release of the recorder extension: bumps the version, then builds the
# store bundle from the bumped tree.
#
# The version is the one step that had to be remembered, and forgetting it is
# not a mild mistake — the Chrome Web Store rejects an upload whose version it
# already has, and it does so after the upload, at the end of the slowest part
# of the process.
#
#   pnpm extension:release           # 0.1.0 -> 0.1.1
#   pnpm extension:release minor     # 0.1.0 -> 0.2.0
#   pnpm extension:release major     # 0.1.0 -> 1.0.0
#   pnpm extension:release 2.0.0     # exactly that
#
# Everything after the bump is `bundle-store-submission.sh`, which rebuilds the
# zip and re-runs the privacy checks itself. This script deliberately does not
# repeat that work: two places that both know how to package the extension is
# two places to drift.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
manifest="$root/apps/extension/manifest.json"
bump="${1:-patch}"
allow_dirty="${ALLOW_DIRTY:-}"

current="$(node -p "require('$manifest').version")"

# A release built from uncommitted work is a zip that matches no commit: if it
# reaches the store, there is no way back to the source that produced it. The
# escape hatch exists because trying a build mid-change is reasonable — it just
# should not be the thing that happens by accident.
# `git diff` alone would miss an untracked file, which is exactly the shape a
# new module the popup imports arrives in — and the one that produced a broken
# package once already.
if [ -z "$allow_dirty" ] && [ -n "$(git -C "$root" status --porcelain -- apps/extension scripts)" ]; then
  echo "The extension has uncommitted changes." >&2
  echo "Commit them first, so the zip matches a commit — or re-run with ALLOW_DIRTY=1." >&2
  exit 1
fi

next="$(node - "$current" "$bump" <<'NODE'
const [current, bump] = process.argv.slice(2);

/**
 * Chrome's rules, which are not semver: one to four dot-separated integers,
 * each 0-65535, no leading zeros, no suffix. "1.0.0-beta" is rejected at
 * upload, and the message does not say why.
 */
const valid = (value) =>
  /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value) &&
  value.split(".").every((part) => Number(part) <= 65535 && String(Number(part)) === part);

if (!valid(current)) {
  console.error(`  the manifest version "${current}" is not one Chrome accepts`);
  process.exit(1);
}

if (!["major", "minor", "patch"].includes(bump)) {
  if (!valid(bump)) {
    console.error(`  "${bump}" is neither major, minor, patch, nor a version Chrome accepts`);
    process.exit(1);
  }
  // An explicit version may go backwards only if someone means it, and the
  // store will refuse it anyway — so this only warns rather than blocking.
  console.log(bump);
  process.exit(0);
}

// Padded to three so `minor` on "1" means "1.1.0" rather than a version with
// no minor to bump.
const parts = current.split(".").map(Number);
while (parts.length < 3) parts.push(0);

const index = { major: 0, minor: 1, patch: 2 }[bump];
parts[index] += 1;
for (let i = index + 1; i < parts.length; i += 1) parts[i] = 0;

console.log(parts.join("."));
NODE
)"

echo "Releasing the recorder extension: $current -> $next"

# Rewritten rather than string-replaced: the version string could appear
# elsewhere in the file, and a regex over JSON is a bug waiting for the first
# manifest that mentions a version in a description.
node - "$manifest" "$next" <<'NODE'
const { readFileSync, writeFileSync } = require("node:fs");
const [file, version] = process.argv.slice(2);

const manifest = JSON.parse(readFileSync(file, "utf8"));
manifest.version = version;
// Two spaces and a trailing newline, which is what the file already is and what
// the repo's formatter would rewrite it to anyway.
writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
NODE

echo "  manifest.json now says $next"
echo

"$root/scripts/bundle-store-submission.sh"

echo
echo "Commit the bump before uploading, so the zip on the store matches a commit here:"
echo "  git add apps/extension/manifest.json && git commit -m \"Release recorder $next\""
