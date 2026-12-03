#!/usr/bin/env bash
#
# Packages the recorder extension for distribution.
#
# Produces dist/veyso-recorder-<version>.zip with manifest.json at the ZIP
# ROOT — the Chrome Web Store rejects an upload whose manifest sits inside a
# folder, and "Load unpacked" users expect to unzip straight into a directory.
#
# Only the files Chrome actually loads are included. Documentation and store
# assets are deliberately left out: everything shipped here is downloaded by
# every user, and a store reviewer reads the manifest, not the README.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
source_dir="$root/apps/extension"
out_dir="$root/dist"

version="$(node -p "require('$source_dir/manifest.json').version")"
name="veyso-recorder-${version}"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT

# Files Chrome loads. Listed explicitly rather than excluded by pattern, so a
# new dev-only file cannot silently end up in a public build.
files=(
  manifest.json
  background.js
  connection.js
  content.js
  panel.js
  offscreen.html
  offscreen.js
  popup.html
  popup.css
  popup.js
)

echo "Packaging Veyso Recorder v${version}"

for file in "${files[@]}"; do
  if [ ! -f "$source_dir/$file" ]; then
    echo "  missing required file: $file" >&2
    exit 1
  fi
  cp "$source_dir/$file" "$staging/$file"
done

# Only the rasterised icons the manifest names — never the whole directory. The
# SVG sources live alongside them and are build inputs, not something every user
# should download; copying the folder wholesale is exactly how a dev-only file
# ends up in a public build.
mkdir -p "$staging/icon"
# Fed in with a here-string rather than a pipe: a pipe puts the loop in a
# subshell, where `exit 1` cannot stop this script, and `read` silently drops a
# final line that has no trailing newline — which is how the largest icon went
# missing the first time.
icons="$(node -p "Object.values(require('$source_dir/manifest.json').icons ?? {}).join('\n')")"
while IFS= read -r icon; do
  [ -n "$icon" ] || continue
  if [ ! -f "$source_dir/$icon" ]; then
    echo "  manifest names a missing icon: $icon" >&2
    exit 1
  fi
  cp "$source_dir/$icon" "$staging/$icon"
done <<< "$icons"

# The typeface, named by popup.css rather than by the manifest, so nothing
# above would have caught its absence. Listed by name for the same reason the
# icons are: a `cp -r` of the folder is how a source file nobody meant to ship
# reaches every user.
# OFL.txt is not optional weight: the licence requires the terms to travel with
# any copy of the font, and every install is a copy.
mkdir -p "$staging/font"
for font in space-grotesk.woff2 OFL.txt; do
  if [ ! -f "$source_dir/font/$font" ]; then
    echo "  missing font/$font — the popup would fall back to a system sans" >&2
    exit 1
  fi
  cp "$source_dir/font/$font" "$staging/font/$font"
done

# Validate before zipping: a manifest that references a file we did not ship
# fails at install time with an opaque error, or worse, passes review and
# breaks for users.
node - "$staging" <<'NODE'
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const dir = process.argv[2];
const manifest = require(join(dir, "manifest.json"));

const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...(manifest.content_scripts ?? []).flatMap((entry) => [...(entry.js ?? []), ...(entry.css ?? [])]),
  ...Object.values(manifest.icons ?? {}),
].filter(Boolean);

const missing = referenced.filter((file) => !existsSync(join(dir, file)));
if (missing.length > 0) {
  console.error(`  manifest references missing files: ${missing.join(", ")}`);
  process.exit(1);
}

// The offscreen document is created at runtime by name, so the manifest never
// mentions it and the check above cannot catch its absence.
if (!existsSync(join(dir, "offscreen.html"))) {
  console.error("  offscreen.html is missing; recording cannot start without it");
  process.exit(1);
}

// Every url() the stylesheet asks for. A missing font does not fail loudly —
// the popup renders in a system sans and looks almost right — which is the
// kind of wrong that ships.
const css = readFileSync(join(dir, "popup.css"), "utf8");
const assets = [...css.matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]);
const absent = assets.filter((file) => !existsSync(join(dir, file)));
if (absent.length > 0) {
  console.error(`  popup.css references missing files: ${absent.join(", ")}`);
  process.exit(1);
}

if (manifest.manifest_version !== 3) {
  console.error("  the Chrome Web Store only accepts Manifest V3");
  process.exit(1);
}

console.log(`  manifest ok — ${referenced.length} referenced files present`);
console.log(`  stylesheet ok — ${assets.length} asset${assets.length === 1 ? "" : "s"} present`);
console.log(`  permissions: ${(manifest.permissions ?? []).join(", ")}`);
console.log(`  host permissions: ${(manifest.host_permissions ?? []).join(", ") || "none"}`);
NODE

mkdir -p "$out_dir"
rm -f "$out_dir/$name.zip"

# -X drops extended attributes; macOS otherwise adds __MACOSX entries that the
# store flags as unexpected files.
(cd "$staging" && zip -q -r -X "$out_dir/$name.zip" .)

size="$(du -h "$out_dir/$name.zip" | cut -f1)"
echo "  wrote dist/$name.zip ($size)"

# ---------------------------------------------------------------------------
# Signing, for verified CRX uploads.
#
# Once the item is opted in to verified uploads, the store rejects anything not
# signed with the registered key — the zip above stops being uploadable and this
# CRX is what goes instead. Until then the zip is still the artefact, which is
# why signing is what happens when a key is offered rather than a requirement.
#
# The private key never lives here. `CRX_SIGNING_KEY` points at it, wherever it
# is kept, and `assert_key_is_clear_of_the_repo` below refuses to proceed if it
# is inside this checkout — a signing key committed once is in every clone and
# every fork for ever, and it cannot be rotated away without a Chrome Web Store
# support ticket.
# ---------------------------------------------------------------------------

public_key="$root/apps/extension/store/verified-upload-key.pub.pem"

assert_key_is_clear_of_the_repo() {
  local key_real repo_real
  key_real="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
  repo_real="$(cd "$root" && pwd -P)"
  case "$key_real" in
    "$repo_real"/*)
      echo "  the signing key is inside this repository: $key_real" >&2
      echo "  Move it out. Committed once, it is in every clone and fork for good," >&2
      echo "  and rotating it means a Chrome Web Store support ticket." >&2
      exit 1
      ;;
  esac
}

if [ -n "${CRX_SIGNING_KEY:-}" ]; then
  [ -f "$CRX_SIGNING_KEY" ] || { echo "  CRX_SIGNING_KEY does not name a file: $CRX_SIGNING_KEY" >&2; exit 1; }
  assert_key_is_clear_of_the_repo "$CRX_SIGNING_KEY"

  # The mistake this catches is signing with the wrong key — a second keypair on
  # the machine, a stale copy, the wrong repo checked out. The store catches it
  # too, but only after the upload, and by then the version is burnt.
  #
  # Comparing the public halves rather than reading the CRX: it is the same
  # question, asked of two files openssl can both print, and it needs no CRX3
  # header parsing to answer.
  if [ -f "$public_key" ]; then
    signing_pub="$(openssl rsa -in "$CRX_SIGNING_KEY" -pubout 2>/dev/null)"
    registered_pub="$(openssl rsa -pubin -in "$public_key" -pubout 2>/dev/null)"
    if [ -z "$signing_pub" ]; then
      echo "  openssl could not read CRX_SIGNING_KEY as an RSA private key" >&2
      exit 1
    fi
    if [ "$signing_pub" != "$registered_pub" ]; then
      echo "  the signing key does not match the key the store has." >&2
      echo "  Registered: apps/extension/store/verified-upload-key.pub.pem" >&2
      echo "  Signing:    $CRX_SIGNING_KEY" >&2
      echo "  Uploading this would be rejected after the upload, burning the version." >&2
      exit 1
    fi
    echo "  signing key matches the registered public key"
  else
    echo "  note: no verified-upload-key.pub.pem committed, so the key is unchecked"
  fi

  chrome="${CHROME_PATH:-}"
  if [ -z "$chrome" ]; then
    chrome="$(node -e '
      const { existsSync, readdirSync } = require("node:fs");
      const { join } = require("node:path");
      const cache = join(process.env.HOME ?? "", "Library/Caches/ms-playwright");
      const dirs = existsSync(cache)
        ? readdirSync(cache).filter((e) => e.startsWith("chromium-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
        : [];
      const found = dirs
        .flatMap((d) => [
          join(cache, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
          join(cache, d, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
          join(cache, d, "chrome-linux/chrome"),
        ])
        .find((p) => existsSync(p));
      process.stdout.write(found ?? "");
    ')"
  fi
  [ -n "$chrome" ] || { echo "  no Chrome found to pack with. Set CHROME_PATH." >&2; exit 1; }

  # Chrome names the output after the staging directory and drops it beside it,
  # so the work happens in a copy with the right name and the result is moved.
  pack_dir="$(mktemp -d)/$name"
  cp -R "$staging" "$pack_dir"
  "$chrome" --pack-extension="$pack_dir" --pack-extension-key="$CRX_SIGNING_KEY" >/dev/null 2>&1 || true
  [ -f "$pack_dir.crx" ] || { echo "  Chrome produced no .crx" >&2; exit 1; }

  rm -f "$out_dir/$name.crx"
  mv "$pack_dir.crx" "$out_dir/$name.crx"
  rm -rf "$(dirname "$pack_dir")"

  # Cr24, then the format version. A CRX2 would be accepted by nothing.
  magic="$(head -c 4 "$out_dir/$name.crx")"
  [ "$magic" = "Cr24" ] || { echo "  output is not a CRX (magic: $magic)" >&2; exit 1; }
  crx_version="$(od -An -tu4 -j4 -N4 "$out_dir/$name.crx" | tr -d ' ')"
  [ "$crx_version" = "3" ] || { echo "  CRX is version $crx_version; the store wants 3" >&2; exit 1; }

  crx_size="$(du -h "$out_dir/$name.crx" | cut -f1)"
  echo "  wrote dist/$name.crx ($crx_size) — CRX3, signed"
fi

echo
echo "Load unpacked : unzip it, then chrome://extensions -> Load unpacked"
if [ -n "${CRX_SIGNING_KEY:-}" ]; then
  echo "Web Store     : upload the .crx; see apps/extension/store/LISTING.md"
else
  echo "Web Store     : upload the zip as-is; see apps/extension/store/LISTING.md"
  echo "                (once verified uploads are on, set CRX_SIGNING_KEY to sign instead)"
fi
