# Deployment

## Before you expose it

**There is no login.** Anyone who can reach the API can read and modify every
project, and can trigger provider calls that cost money. Compose binds the web
app, API and site to `127.0.0.1`, so out of the box only this machine can reach
them. To share it, put it behind your own authenticating reverse proxy (OIDC, basic
auth) or a VPN, and keep the ports on `127.0.0.1`. See [SECURITY.md](../SECURITY.md).

## Single host with Docker Compose

```bash
cp .env.example .env
# Set at least the hostname your reverse proxy serves Veyso under (see
# SECURITY.md), and your provider keys:
#   ALLOWED_HOSTS=video.example.com
#   OPENAI_API_KEY=...  ELEVENLABS_API_KEY=...
docker compose up --build -d
```

Both keys, and a default narrator, can be set from the app's settings page
instead, so a deployment can ship with neither variable and be configured after
it starts. Saved values are stored encrypted and take precedence over anything
here.

Optional, and safe to leave unset:

| Variable                                                         | Effect when unset                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SETTINGS_SECRET`                                                | A key is generated into the storage volume on first use. Set it to keep the key out of the volume you back up.                                                                                                                                  |
| `ELEVENLABS_VOICE_ID`                                            | Choose a default narrator on the settings page instead. Without either, the voice provider uses whatever ElevenLabs defaults to.                                                                                                                |
| `ANTHROPIC_API_KEY`                                              | No script is written — Anthropic is the only writer, and a run is refused rather than filled with placeholder narration.                                                                                                                        |
| `ANTHROPIC_MODEL`, `SCRIPT_MODEL`                                | `claude-opus-5` writes the script. `SCRIPT_MODEL` overrides `ANTHROPIC_MODEL` for the script alone.                                                                                                                                             |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                                 | No screen analysis: cuts fall back to FFmpeg scene detection, and a recording with no commentary cannot get a script. The model walks a built-in fallback chain unless set.                                                                     |
| `PROVIDER_MODE`, `OPENROUTER_API_KEY`, `OPENROUTER_SCRIPT_MODEL` | `individual`: one account per vendor. `openrouter` sends the language work through one key; transcription and voice keep their own providers.                                                                                                   |
| `CUT_SOURCE`                                                     | `frames` cuts narrated uploads from what the screen shows (OpenAI Decisions, about 1 cent a minute); `transcript` or unset keeps silence-based cuts. Set `transcript` to turn frames off.                                                       |
| `CUT_PROVIDER`, `CUT_MODEL`                                      | Cut planning shares the script provider. Set these to send the high-volume cut decisions to a cheaper model — `openai`, `decisions` (OpenAI's Decisions API, with `CUT_DECISION_THRESHOLD` setting how sure it must be), `anthropic` or `mock`. |
| `TRANSCRIPTION_MODEL`, `ELEVENLABS_MODEL_ID`                     | `whisper-1` and `eleven_multilingual_v2`. `OPENAI_TRANSCRIPTION_MODEL` is the older name and still works.                                                                                                                                       |

Compose binds every published port to loopback only. Put your own TLS
terminator and authenticating proxy in front of the `web` container. Postgres
runs in the same Compose project; point `DATABASE_URL` at a managed instance and
remove the service for anything larger.

Migrations run as a one-shot `migrate` service that both the API and the worker
wait for, so neither can race an unmigrated schema. It uses `prisma migrate
deploy` — migrations are never generated in production.

## Sizing

Rendering is the expensive part, and it parallelises: Remotion runs several
headless Chrome tabs at once, so throughput tracks core count. Leave
`RENDER_CONCURRENCY` blank and it picks from the cores available; set a number
only to hold a render back on a machine that is doing other work.

- **Worker** — the one to give resources to. 4 CPUs and 6 GB is a reasonable
  start; `shm_size: 1gb` matters because Chromium uses shared memory heavily.
- **API** — small. It validates, stores metadata and streams files.
- **Postgres** — small. Media lives in object storage, not in rows.

Scale by running more worker replicas. The queue uses `FOR UPDATE SKIP LOCKED`,
so they coordinate through Postgres with no extra infrastructure. On
`STORAGE_PROVIDER=local` they must all share the same storage volume, which in
practice means one host; on `s3` they need nothing in common but the database.

## Storage

`STORAGE_PROVIDER` decides how far the deployment can spread.

**`local`** keeps assets in `LOCAL_STORAGE_PATH`, which must then be a volume
that the API and every worker can read and write — the API writes uploads,
workers read them and write renders. That is one host, and nothing larger: the
local provider is not network-shared.

**`s3`** keeps them in a bucket, and the API and the workers stop needing to
share anything but a database. It is what makes them separate machines, separate
scaling, and separate failures. Set `S3_BUCKET` and, for anything that is not
AWS, `S3_ENDPOINT`; the rest of the settings are in `.env.example`. It has been
run against Tigris, MinIO and R2's shapes — the differences between them are all
in those two variables and `S3_FORCE_PATH_STYLE`.

On `s3`, `WORK_DIR` is no longer only scratch: ffmpeg and Remotion cannot be
handed a URL, so assets are downloaded into it and kept for
`S3_CACHE_TTL_HOURS`. Give it room — a 4K master and its proxy at once. Nothing
in it is precious; losing the lot costs a download.

To develop against object storage without a cloud account:

```bash
docker compose --profile s3 up -d minio
```

Nothing prunes old renders either way. Add a retention job, or you will
eventually fill the volume — or, on a bucket, discover the bill.

## Health checks

- `GET /health` — liveness. Answers without touching Postgres, so a database
  outage does not cause a restart loop.
- `GET /ready` — readiness. Queries Postgres and reports which providers are
  live; returns 503 when the database is unreachable.

Route traffic on `/ready`, restart on `/health`.

## Operations

Job state lives in the `Job` table: `status`, `step`, `progress`, `attemptCount`
and `error`. To see what is stuck:

```sql
SELECT id, type, status, step, progress, "attemptCount", error
FROM "Job" WHERE status IN ('queued', 'processing') ORDER BY "createdAt";
```

A worker that dies mid-job leaves the row `processing`; another worker reclaims
it once `lockedAt` passes `JOB_STALE_MINUTES`. To retry a failed job by hand,
set its status back to `queued`.
