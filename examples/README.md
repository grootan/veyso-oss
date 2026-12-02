# Example

`input.mp4` is generated rather than committed, so the repository stays free of
binary files:

```bash
./scripts/make-example.sh
```

That writes a 20-second synthetic "screen recording" with an audio track. Then
run the whole pipeline over it:

```bash
pnpm video-tool run examples/input.mp4 \
  --head examples/head.json \
  --end examples/end.json \
  --output ./outputs/example.mp4
```

Or in one step: `pnpm example`.

The result is a single MP4 containing:

```
HEAD card  →  zoom transition  →  BODY recording  →  fade  →  END card
                                  with captions,
                                  cursor and zoom
```

`head.json` and `end.json` show the shape of a bookend section. Both are
optional — pass `--no-head` or `--no-end` to leave one out.

With no API keys set the mock providers run, so this works offline and produces
the same output every time.
