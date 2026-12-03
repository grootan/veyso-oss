# Veyso

Turn a screen recording into a finished, narrated video. The AI writes the first
draft — transcript, script, narration, the moments worth zooming into — and you
edit it in the browser before Remotion renders the final MP4.

```
Recording → Transcript → AI script → Actions → Voice → Timeline
                                                          ↓
                                          you review and edit it
                                                          ↓
                                                   Remotion → MP4
```

The AI never gets the last word. Everything it produces lands in a timeline you
can change, and the editor previews with the same composition the renderer uses,
so what you approve is what gets encoded.

---

## Quick start

```bash
git clone <repository>
cd veyso
cp .env.example .env
docker compose up --build
```

Open <http://localhost:8080>. There is no sign-in: you land on your projects.

Veyso has no login and listens on `127.0.0.1` only, so it is reachable from this
machine and nothing else. To share it, put it behind your own authenticating
reverse proxy or a VPN. See [SECURITY.md](SECURITY.md).

The browser extension sends recordings to the address saved in its popup; press
**Save** once there so Chrome grants it access to that address. Other websites
get no CORS grant, and the API answers only to `localhost`-style hostnames unless
you list yours in `ALLOWED_HOSTS` (see [SECURITY.md](SECURITY.md)).

Nothing else to install — FFmpeg, Chromium and Postgres all run in containers.
**No API keys are required to try it:** with the provider keys blank the
pipeline runs on deterministic mock providers, so you can walk the entire flow
before signing up for anything. Add keys to `.env` and restart to use the real
ones.

### What you can do

1. Create a project and upload a screen recording — it becomes the **BODY**.
2. Watch the pipeline run: audio extraction, transcription, script, action
   detection, narration, timeline.
3. Review the AI script beside the original transcript, and edit it. Only the
   lines you change are re-voiced.
4. Open the editor. Add a **HEAD** intro and an **END** outro, set transitions,
   tune captions, and adjust where the video zooms.
5. Export and render. Download the MP4.

---

## Providers

Every external capability sits behind an interface, and each one falls back to a
mock when its key is missing. A partial configuration degrades to something that
still works rather than failing at the first step.

| Capability       | Default implementation                       | Environment                                     |
| ---------------- | -------------------------------------------- | ----------------------------------------------- |
| Transcription    | OpenAI Whisper                               | `OPENAI_API_KEY`                                |
| Script           | Anthropic                                    | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`          |
| Cut planning     | Follows the script; `CUT_PROVIDER` to switch | `CUT_PROVIDER`, `CUT_MODEL`                     |
| Voice            | ElevenLabs                                   | `ELEVENLABS_API_KEY` (voice chosen in Settings) |
| Action detection | FFmpeg scene analysis (no vision model)      | —                                               |
| Storage          | Local filesystem                             | `LOCAL_STORAGE_PATH`                            |

Set `PROVIDERS=mock` to force mocks even when keys are present.

Keys and model choices can also be set from **Settings** in the app, which
stores them encrypted and takes precedence over the environment. Each field
shows where its current value came from, so an inherited key and a saved one are
never confused. The script model can be overridden per project from the editor,
next to the narrator.

**Action detection has two modes.** If your recorder can emit interaction
metadata, `POST /api/projects/:id/actions` and it is used verbatim — it knows
what was clicked, which no amount of analysis can recover. Otherwise the
FFmpeg-based detector finds the moments the picture changes sharply and you
place the focus box in the editor. The core never depends on a vision model.

---

## Command line

The CLI runs the same pipeline without the portal or a database.

```bash
pnpm video-tool run examples/input.mp4 \
  --head examples/head.json \
  --end examples/end.json \
  --output ./outputs/final.mp4
```

Each stage is also a command, so you can re-run one without repeating the
others. State lives in a `*.project.json` beside the recording.

```bash
pnpm video-tool transcribe ./input.mp4
pnpm video-tool generate-script ./input.project.json
pnpm video-tool detect-actions  ./input.project.json
pnpm video-tool generate-voice  ./input.project.json
pnpm video-tool build-timeline  ./input.project.json --head head.json
pnpm video-tool render          ./input.project.json --output ./out.mp4
```

Try the whole thing with a generated sample recording:

```bash
pnpm example
```

---

## Local development

Docker is the supported runtime; this path is for working on the code. You need
Node 22, pnpm 9, FFmpeg, and Docker for Postgres.

```bash
pnpm install
pnpm db:generate    # Prisma client; typecheck and tests need it
pnpm db:up          # Postgres in a container
pnpm db:migrate     # apply migrations
pnpm dev            # web on :5173, API on :3000, worker polling
```

Point `DATABASE_URL` at `localhost` rather than `postgres` when running natively.

```bash
pnpm typecheck      # every package
pnpm lint
pnpm test           # database-backed tests skip if Postgres is not up
pnpm build          # typecheck + the web bundle
pnpm remotion:studio
```

Packages are consumed as TypeScript source rather than compiled output — the
apps run through `tsx`, and Vite and Remotion's bundler compile the workspace
alongside them. There is no build step between editing a package and seeing the
change.

---

## How it fits together

```
                        Web portal (React + Remotion Player)
                                     │
                                     ▼
                        API (Fastify + Prisma + Zod)
                          │                      │
                 enqueues jobs            serves assets
                          │                      │
                          ▼                      ▼
                     Postgres  ◄──────────  Worker
                                          ┌──────────────┐
                                          │ FFmpeg       │
                                          │ Providers    │
                                          │ Remotion     │
                                          │ Chromium     │
                                          └──────────────┘
```

- **`packages/core`** — the domain. Zod schemas for the timeline, scenes,
  actions, captions and audio; the provider interfaces; the layout maths.
- **`packages/timeline`** — turns pipeline output into a validated timeline:
  scene planning, narration packing, focus effects, captions.
- **`packages/remotion`** — the one composition. HEAD, BODY, END, transitions,
  captions, cursor, zoom, spotlight, callout.
- **`packages/providers`** — transcription, script, voice and vision behind
  interfaces, each with a mock.
- **`packages/media`** — storage and FFmpeg. Every subprocess is spawned with an
  argument array; every key is validated and confined to the storage root.
- **`apps/renderer`** — the shared render engine used by the worker and the CLI.

### Two principles the code holds to

**The timeline is the source of truth.** It contains enough for Remotion to
render with no provider calls and no database access. The editor preview and the
final render consume the same document through the same `computeLayout`
function, so they cannot drift.

**Nothing AI-shaped happens at render time.** Providers run in the pipeline,
write their output to storage, and are finished. A render is deterministic and
works offline.

---

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — the pipeline, the timeline
  format, and why the boundaries sit where they do
- [`docs/providers.md`](docs/providers.md) — adding a provider
- [`docs/deployment.md`](docs/deployment.md) — running it in production, on a
  single host with Compose
- [`SECURITY.md`](SECURITY.md) — the threat model and how to report an issue
- [`CONTRIBUTING.md`](CONTRIBUTING.md)

## Licence

MIT — see [`LICENSE`](LICENSE).
