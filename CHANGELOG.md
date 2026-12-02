# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Self-host only: no login, no billing.** Docker Compose now publishes the web
  app, API and site on `127.0.0.1` only, so a default install is reachable from
  the machine it runs on and nothing else. The docs say to share it behind your
  own authenticating reverse proxy or a VPN. The PropelAuth, Stripe, Resend and
  interest-form settings are gone from `.env.example`, Compose and the nginx
  template. The hosted service's deploy tooling is not part of this repository.
  `scripts/check-self-host.sh` fails if any of the removed settings comes back. The
  extension sends to the address saved in its popup; press Save once so Chrome grants access.
- **Other websites can no longer reach your install.** With no login, a page
  open in the same browser could call the API on `localhost`. CORS is now granted
  only to the browser extension and the origins in `CORS_ORIGIN`, a write
  carrying another site's `Origin` gets a 403, and so does a request whose `Host`
  is not loopback or listed in the new `ALLOWED_HOSTS` (DNS rebinding). The API
  and the Vite dev server now listen on `127.0.0.1` when run natively.
- **Upgrading an old private install:** start from a fresh Postgres volume
  (migrations were squashed).

### Added

- **Browser recorder extension** (`apps/extension`) — records a Chrome tab plus
  the clicks, typing and scrolling in it, so the pipeline can place zooms and
  callouts on the elements you actually used instead of guessing from scene
  changes. Mixes microphone narration into the recording, which is what the
  transcript and AI script are built from.
- Release tooling for the extension: `pnpm extension:package` builds a store-ready
  zip, `pnpm extension:screenshots` produces 1280x800 listing images, and
  `pnpm extension:verify` runs privacy checks in a real browser. Submission
  material lives in `apps/extension/store/`.
- Delete a project from the dashboard or its own page, removing the database rows
  and reclaiming the media from disk.
- Tone and audience presets on project creation, which feed the script prompt.

### Fixed

- **The recorder could capture passwords.** Element labels were read from any
  control's `value`, so clicking a password field that a password manager had
  filled captured the secret in plaintext — into the database, and into the
  rendered video as a callout. Values are now read only from buttons, where the
  value is the visible caption.
- Relative `LOCAL_STORAGE_PATH` resolved against the current working directory,
  so `pnpm dev` gave the API and the worker separate storage folders and every
  job failed with "Asset not found". Paths now anchor to the workspace root.
- Browser recordings were rejected as unplayable: `MediaRecorder` writes WebM
  with no duration in the container, so probing reported zero. Duration is now
  measured by decoding when the container does not declare it.
- A failed narration step discarded the whole project. It now completes the
  draft, keeps the recording's own audio, and reports what is missing.
- The recording's own audio stayed ducked to 15% even with no narration to sit
  under, making the finished video nearly silent.
- The pipeline list showed a spinner on "Uploaded" for draft projects, claiming
  work was underway while actually waiting on the user.

## [0.1.0] — 2026-08-19

First release. A complete vertical slice: upload a recording, get a finished
MP4, and edit everything in between.

### Added

- **Pipeline** — audio extraction, transcription, AI script generation, action
  detection, narration synthesis and timeline assembly, running as retryable
  background jobs with real progress reporting.
- **Providers** — OpenAI Whisper for transcription, Anthropic and OpenAI for
  script generation, ElevenLabs for voice, and an FFmpeg-based action detector
  that needs no vision model. Every one has a deterministic mock, so the whole
  product works with no API keys.
- **Timeline engine** — scene planning, narration packing that never overlaps,
  focus-effect planning, caption building, and a single `computeLayout` shared
  by the editor and the renderer.
- **Remotion composition** — HEAD, BODY and END sections; eleven transitions;
  captions with word-level highlighting; animated cursor, zoom, spotlight,
  highlight and callout effects; layered audio with fades.
- **Web portal** — dashboard, project creation with upload progress, a live
  pipeline view, side-by-side script review, and a visual editor with a Remotion
  preview, draggable focus boxes, autosave, undo/redo and timeline versioning.
- **API** — Fastify with Zod validation on every request, range-aware asset
  serving, and liveness and readiness probes.
- **CLI** — `video-tool`, each pipeline stage as a command plus a single `run`
  that does all of them.
- **Docker** — `docker compose up --build` brings up Postgres, the API, the
  worker (with FFmpeg and Chromium) and the portal. Nothing to install locally.

### Known limitations

- No authentication or multi-tenancy — see [SECURITY.md](SECURITY.md).
- `S3StorageProvider` is a placeholder that fails loudly if selected; only local
  storage is implemented.
- Action detection without recorder metadata finds _when_ something happened but
  not _what_ was clicked, so focus boxes are placed by hand in the editor.

[Unreleased]: https://github.com/OWNER/REPO/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/OWNER/REPO/releases/tag/v0.1.0
