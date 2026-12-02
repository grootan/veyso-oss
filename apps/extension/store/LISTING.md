# Chrome Web Store listing

Everything the submission form asks for, ready to paste. Upload
`dist/veyso-recorder-<version>.zip` from `pnpm extension:package`.

> **Re-checked against the code for 0.3.0.** The recorder sends to a Veyso you
> run yourself, at an address you type into the popup (default
> `http://localhost:8080`). There is no account, no sign-in and no address fixed
> in the code. A store listing is a public promise, so anything that no longer
> holds has been removed rather than softened.

---

## Item details

**Name** (45 char limit)

```
Veyso Recorder
```

**Summary** (132 char limit)

```
Record a browser tab and capture what you clicked, so your demo video can zoom to the right thing automatically.
```

**Category:** Developer Tools
**Language:** English

---

## Description

Pasted as-is. Paragraphs are deliberately not hard-wrapped: the store reflows
them to its own column width, and pre-wrapped lines come out ragged.

```
Turn a screen recording into a polished demo video — without hand-placing a single zoom.

Ordinary screen recorders give you a video file. Veyso's recorder also captures WHAT YOU DID: that you clicked the button labelled "Create Project" at 12.4 seconds, and exactly where on screen it was. Veyso uses that to zoom, move a cursor and caption the moment automatically, instead of you scrubbing a timeline hunting for it.

WHAT IT RECORDS
• The tab you choose — not your whole screen, so nothing else leaks in
• That tab's audio, so the demo still sounds right
• Your microphone, which becomes the narration Veyso rewrites into a script
• Clicks, typing and scrolling, with the on-screen position of each control

WHAT VEYSO DOES WITH IT
• Transcribes your narration and rewrites it into a script you can edit
• Speaks that script in a natural voice, in place of the original audio
• Zooms and moves a cursor to each moment you interacted with
• Captions what the voice actually says, in sync with it
• Adds a title card, an end card and transitions between them
• Optionally cuts the dead air — the waits, the reading, the hunting for a menu
• Blurs anything on screen you would rather not show
• Renders a finished MP4 — 720p, 1080p or 4K, with no watermark

REQUIRES YOUR OWN VEYSO
This extension is the recorder for Veyso, which you run yourself. Type your Veyso's address into the extension (it starts at http://localhost:8080) and it hands the recording straight to your install when you stop. There is nothing to sign up for.

PRIVACY
Recordings go to the Veyso address you entered and are processed there. The extension itself has no analytics, no telemetry and no tracking of any kind, and it can only reach the tab you chose to record — it holds no permission to see your other tabs. What happens to a recording after it is uploaded, including every AI provider that sees part of it, depends on how your Veyso is set up and is described in its own documentation.

It never records what you type. Labels for the things you click come from a control's visible caption, aria-label, placeholder, title, alt or name — never from what is inside it. A password field gives up the label "input", not the password, even when a password manager filled it in. That behaviour is covered by an automated check that has to pass before the extension can be packaged.

Be aware that the video itself captures whatever is on screen, exactly as any other screen recorder would. You can blur regions in the editor afterwards, but Veyso cannot know what is sensitive unless you tell it.
```

**Single purpose** (required)

```
Record a browser tab, together with the user's interactions in it, and upload
both to the user's own Veyso server.
```

---

## Permission justifications

The full text submitted to the Privacy tab lives in
[`PRIVACY-FORM.md`](PRIVACY-FORM.md) — that is the copy to paste. This table is
the summary, so a reader of this file does not have to open the other one.

| Permission                                           | What it is for                                                                                                                                                             |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabCapture`                                         | Captures video and audio of the single tab the user selects. A tab rather than the screen, so interaction coordinates map exactly onto the video frame.                    |
| `audioCapture`                                       | Records narration through the chosen microphone. Veyso transcribes it into the video's script; without it there is no script to work from.                                 |
| `offscreen`                                          | An MV3 service worker has no DOM and is killed when idle, so it cannot own a `MediaRecorder`. The offscreen document hosts it for the recording's lifetime.                |
| `storage`                                            | The server address, the chosen microphone, and the in-progress recording's state so it survives the worker being suspended.                                                |
| `scripting`                                          | Injects the recording panel into the tab on the toolbar click. Injected rather than messaged, because already-open tabs still run the previously installed content script. |
| `activeTab`                                          | Grants the one tab, at the one click. It is what lets the extension work without the `tabs` permission and its browsing-history warning.                                   |
| `optional_host_permissions: http://*/*, https://*/*` | Requested at runtime, for the one address the user types, when they press Save. Where recordings are uploaded. Nothing is granted at install.                              |
| `content_scripts` on `http://*/*`, `https://*/*`     | The user may record any site, so the observer must be able to run wherever they demo. Inert until a recording starts, and it never reads field contents.                   |

---

## Data disclosure form

Do not answer it from here. [`PRIVACY-FORM.md`](PRIVACY-FORM.md) is the single
source for every Privacy-tab field, including which data types to tick and why.

This file used to carry its own copy of those answers, and the two had already
drifted apart by the time anyone noticed — which is exactly the failure mode
worth avoiding on a form where a wrong answer is a takedown rather than a typo.

**Privacy policy URL:** `https://veyso.io/privacy` — the store requires a public
URL; it must describe the recorder as `PRIVACY.md` does.

---

## Assets

| Asset              | Requirement                            | Where                               |
| ------------------ | -------------------------------------- | ----------------------------------- |
| Store icon         | 128×128 PNG                            | `apps/extension/icon/128.png`       |
| Screenshots        | 1280×800 PNG, at least one, up to five | `apps/extension/store/screenshots/` |
| Small promo tile   | 440×280 PNG, no alpha (required)       | `apps/extension/store/promo/`       |
| Marquee promo tile | 1400×560 PNG, no alpha                 | `apps/extension/store/promo/`       |

A listing without a small promo tile is sorted below every listing that has one,
and an item cannot be featured without a marquee tile.

Regenerate screenshots with `pnpm extension:screenshots` (needs Veyso running)
and the promo tiles with `pnpm extension:promo`. Both are checked in.

---

## Before submitting

1. `pnpm extension:verify` — confirms no typed values are captured. Needs the
   web app running on `http://localhost:5173`; it drives a real page, so with
   nothing there it fails on a connection refusal rather than on a finding
2. `pnpm extension:package` — builds the zip, and the signed `.crx` as well when
   `CRX_SIGNING_KEY` is set (see **Verified uploads** below)
3. Check the version in `manifest.json` is higher than the published one; the
   store rejects a re-upload of the same version
4. Confirm the hosted privacy policy still describes what ships, and that its
   "last updated" date is not older than the behaviour being submitted

---

## Review notes

The extension uploads to a Veyso server the reviewer runs themselves, so there is
no account to provide. Paste this:

```
This extension is the recorder for Veyso, a self-hosted app. It has no account or sign-in: it uploads recordings to the Veyso address typed into its popup (default http://localhost:8080).

To exercise it end to end:
1. Start a Veyso (docker compose up), or point the popup at one you already run.
2. Click the extension's toolbar button. A recording panel is injected into the page. The line at the bottom says "Sending to <address>" when the server is reachable, and "Can't reach Veyso at <address>. Is it running?" when it is not.
3. To use a different address, type it into the field and press Save. Chrome asks once for permission to reach that address.
4. Record a few seconds, click something, and press Stop. The recording uploads and a new project appears in Veyso.

Recording only ever begins from a click inside the extension. The content script is present on all http and https pages so that clicks can be observed in whichever site the user chooses to demo, but it captures nothing until a recording is explicitly started. On the configured Veyso address (and loopback addresses) it additionally answers a version check so the web app can tell the extension is installed; that is the only thing it listens for there.
```

---

## Verified uploads

Opting in to verified CRX uploads means the store rejects any upload not signed
with a key you registered. Someone who compromises the Google account still
cannot push an update, which for a recorder that captures the screen, every
click is the attack worth closing: a malicious
update reaches every install silently.

The store repackages a verified upload with the item's existing key, so **the
extension ID does not change.**

### Do it in this order

The order is the whole of the risk. Opt in first and find the signing flow
broken, and there is no way to ship at all — not a rollback, a wait for Chrome
Web Store support.

1. **Generate the keypair**, somewhere that is not this repository:

   ```
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out veyso-recorder-signing.pem
   openssl rsa -in veyso-recorder-signing.pem -pubout -out verified-upload-key.pub.pem
   ```

2. **Store the private key** where it can be lost neither to a laptop failure
   nor to a repository being read. Encrypted at rest, with the passphrase kept
   somewhere else, and a second copy offline. Losing it means a support ticket,
   not a new key — and so does opting back out.

3. **Commit the public half** to `apps/extension/store/verified-upload-key.pub.pem`.
   Public keys are safe to publish, and committing it is what lets
   `package-extension.sh` prove it is signing with the key the store expects
   rather than a stale copy — a check the store also makes, but only after the
   upload, by which point the version number is spent.

4. **Prove the signing works**, still opted out:

   ```
   CRX_SIGNING_KEY=/path/to/veyso-recorder-signing.pem pnpm extension:package
   ```

   Then drag `dist/veyso-recorder-<version>.crx` into `chrome://extensions` with
   Developer mode on, and confirm it installs.

5. **Only then opt in** — Developer Dashboard, the item's Package tab, Opt in,
   paste the contents of the public key file.

6. **Make the first signed upload a patch bump**, so a rejection costs a version
   number and nothing else.

### After opting in

`pnpm extension:package` without `CRX_SIGNING_KEY` still builds a zip, and that
zip is no longer uploadable — the store will refuse it. The script says which
artefact to upload in its last line; that line is the thing to read.
