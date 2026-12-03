# Recorder extension

Records a Chrome tab **and what you clicked in it**, then hands both to Veyso.
The clicks are the point — a screen recording tells the pipeline that
the picture changed; this tells it that a button labelled "Create Project" was
pressed at 12.43s, which is what lets the video zoom to the right place with the
right caption, automatically.

## Install

1. Start your Veyso. A fresh install of the extension sends to
   `http://localhost:8080`; with `pnpm dev` the API is on `http://localhost:3000`.
2. Open `chrome://extensions`, turn on **Developer mode**.
3. **Load unpacked** → select this folder.

There is no build step. The source is what Chrome loads, so edit a file, hit
reload on the extension card, and you are testing the change.

## Use

Click the icon → check the server address at the bottom (type yours and press
**Save** if it is not `http://localhost:8080`; Chrome asks once to allow
access to that address) → choose your **microphone** → **Start
recording**. A `REC` badge appears. Do your demo, talking through it. Click the
icon again → **Stop and send**.

The live meter under the microphone picker shows the input as you speak. Check
it before you start: discovering the microphone was muted _after_ the take is
the most expensive mistake this tool can let you make.

The extension creates the project if needed, posts the actions, then uploads the
video — which starts the pipeline. Open the link in the popup to watch it run.

## Why it captures the tab, not the screen

`chrome.tabCapture` records the tab's rendered viewport. The content script
reports coordinates relative to that same viewport, normalised to 0–1. Because
the two surfaces are identical, a click at 62% across the viewport is at 62%
across the video frame — no scaling, no devicePixelRatio maths, and it stays
correct if the video is later rendered at a different resolution.

Capturing the whole screen would break that: the video would include browser
chrome and the desktop, so viewport coordinates would no longer line up with
frame coordinates and every focus box would land in the wrong place.

## How the pieces fit

| File            | Role                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `background.js` | Service worker. Brokers everything, owns the session, uploads.                                                    |
| `offscreen.js`  | Holds the `MediaRecorder`. An MV3 worker has no DOM and gets killed when idle, so the recorder cannot live there. |
| `content.js`    | Watches the page for clicks, typing and scrolling; reports normalised rectangles and labels.                      |
| `popup.js`      | Start/stop and the server address. Holds no state — it is destroyed whenever it loses focus.                      |

Actions are timestamped against the moment recording started, and the background
script banks them whenever the page unloads, so **navigating mid-demo does not
lose the clicks from the previous page**.

## Why the microphone matters

The pipeline's first step is transcribe → AI script. **Your narration is what it
transcribes.** Recording tab audio alone means a silent demo produces an empty
transcript and no script to review, so the microphone is mixed into the
recording by default.

Tab audio and microphone are combined through a `MediaStreamDestination`. Tab
audio is also played back to your speakers — capturing a tab otherwise mutes it
for you — while the microphone deliberately is not, or you would hear yourself
echo.

Choose **No microphone (tab audio only)** when the page itself is the sound, and
the pipeline will transcribe that instead.

## What it captures

- **click** — the nearest button/link/input to what you hit, with its visible
  text, `aria-label`, placeholder or title as the label
- **typing** — one action per field, emitted when you stop typing, rather than
  one per keystroke
- **scroll** — at most one per second

Uploaded actions are stored with `source: "metadata"`, and the pipeline **skips
video analysis entirely** when any are present. Re-running the pipeline never
discards them.

## Releasing

```bash
pnpm extension:verify       # privacy checks in a real browser (needs Veyso running)
pnpm extension:package      # -> dist/veyso-recorder-<version>.zip
pnpm extension:screenshots  # -> store/screenshots/*.png at 1280x800
```

`store/LISTING.md` holds everything the Chrome Web Store submission form asks
for, including per-permission justifications and reviewer notes.
`store/PRIVACY.md` is the privacy policy — the store will not accept a
submission without hosting it at a public URL.

Bump `version` in `manifest.json` before each release; the store rejects a
re-upload of a version it already has.

## What it never captures

The recorder does not read the contents of form fields. Labels come from a
control's caption, `aria-label`, placeholder, `title`, `alt` or `name` — and
from its `value` only for buttons, where the value _is_ the caption.

This is deliberate and load-bearing. A password field renders dots but holds the
password in `value`, so reading values indiscriminately captured in plaintext
exactly what the page hid, including secrets filled in by a password manager.
`pnpm extension:verify` drives a real browser to prove it stays fixed.

## Limits

- **Only the top frame.** Cross-origin iframes get their own isolated content
  script whose coordinates are iframe-relative, so capturing them would put
  boxes in the wrong place. They record as video, just without actions.
- **Not on `chrome://` pages.** Chrome forbids capture and content scripts there.
- **WebM output.** Chrome records VP9/Opus; the API and the renderer both accept it.
- **No auth.** Veyso has no accounts, so the extension sends nothing to prove who
  it is. Do not point it at a server you would not want anyone on the network to
  record into.

## Configuring the server

The field at the bottom of the popup sets the server (default
`http://localhost:8080`) and is stored per-browser. The line under it reads
`Sending to <address>`, or `Can't reach Veyso at <address>. Is it running?` when
`GET /api/recorder/ping` fails. After the first **Save**, reload any Veyso tab
that was already open so the extension can reach it. The popup's "Open project" link assumes that with
the dev API on port 3000 the web app sits on 5173 of the same host, which is the
`pnpm dev` layout.
