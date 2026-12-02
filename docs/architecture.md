# Architecture

## The shape of the thing

A recording goes in, a video comes out, and a person edits the middle. Three
processes do the work.

```
Browser ──► API ──► Postgres ◄── Worker
              │                    │
              └──── storage ───────┘
```

- **API** (Fastify) validates requests, stores metadata, serves media, and
  enqueues jobs. It never does slow work.
- **Worker** claims jobs and does everything expensive: FFmpeg, provider calls,
  and Remotion renders.
- **Postgres** holds metadata and the job queue. Media never goes in the
  database — only keys pointing into storage.

## The pipeline

One `process` job runs the whole first draft. Each step is idempotent, so a
retry re-runs from the top and overwrites its own output rather than duplicating
it.

| Step               | Does                                        | Falls back to                  |
| ------------------ | ------------------------------------------- | ------------------------------ |
| `audio-extracted`  | FFmpeg extracts mono 16 kHz MP3             | skipped for a silent recording |
| `transcribed`      | Transcription provider                      | mock transcript                |
| `script-generated` | LLM rewrites the transcript as narration    | mock rewriter                  |
| `actions-detected` | Scene-change analysis, or ingested metadata | none needed                    |
| `voice-generated`  | One clip per scene, reusing unchanged text  | silent WAV of correct length   |
| `timeline-built`   | Assembles and validates the timeline        | —                              |

The processing screen reads its state from what exists in the database, not from
a timer. If a step reports done, its output is on disk.

## The timeline

The timeline is the source of truth and the contract between every part of the
system.

```jsonc
{
  "version": 1,
  "fps": 30,
  "width": 1920,
  "height": 1080,
  "sections": {
    "head": { "duration": 4, "content": { "kind": "card", "title": "…" } },
    "body": {
      "assetKey": "source/…mp4",
      "duration": 48,
      "actions": [/* what the user did */],
      "focus": [/* what the renderer draws about it */],
    },
    "end": { "duration": 5, "content": { "kind": "card", "cta": "…" } },
  },
  "transitions": { "headToBody": { "type": "zoom", "duration": 0.6 } },
  "audio": [/* narration, original audio, music — with fades */],
  "captions": { "enabled": true, "style": {}, "cues": [] },
}
```

Three properties matter:

**It is complete.** Remotion can render it with no provider calls and no
database access. That is what makes a render deterministic and re-runnable.

**`actions` and `focus` are separate.** An action is a fact about the recording
("a click at 12.4s, here"). A focus effect is the decision about what to draw
("zoom to 1.35× for 1.5s, cursor travelling in"). Keeping them apart means
re-running detection does not discard the user's tuning, and the renderer never
has to make a decision.

**Transitions overlap.** A 0.6s HEAD→BODY transition pulls BODY 0.6s earlier
rather than inserting a gap, so the finished video is _shorter_ than the sum of
its sections. `computeLayout` is the only place this is worked out, and both the
editor and the renderer call it. That is the whole reason preview and output
cannot drift.

## Rendering

```
Timeline JSON
     │
     ├──► Remotion Player (editor preview)
     └──► Remotion renderMedia (worker / CLI)
```

Same composition, same props, same layout function. The worker starts a
throwaway HTTP server on loopback over the storage root so the headless browser
can fetch media with range requests, then tears it down.

A render job snapshots the timeline at the moment it is queued. Editing
afterwards does not change the file currently encoding.

## The queue

A Postgres table with `FOR UPDATE SKIP LOCKED`. Two workers racing pick
different rows instead of blocking, and a job whose worker died is reclaimed
once its lock goes stale. Only recoverable failures are retried — a malformed
upload fails the same way every time, and retrying it just delays the error the
user needs to see.

The interface is deliberately narrow (`enqueue`, `claim`, `complete`, `fail`,
`progress`) so BullMQ can replace it without touching the pipeline.

## Why the packages split this way

`packages/core` holds the domain and depends on nothing but Zod. Everything else
depends on it, and it depends on no database, no HTTP framework and no renderer.
That is what lets the CLI run the same pipeline with no Postgres, and lets the
web bundle import the timeline schema without pulling in Prisma.
