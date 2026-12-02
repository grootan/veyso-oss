# Privacy tab — answers to paste

Every field on the Chrome Web Store's Privacy tab, in order. Each box has a
1,000 character limit; all of these are well inside it.

Reviewers reject vague answers — "needed for the extension to work" is the most
common reason a submission comes back — so each one names the feature it
enables and, where it matters, why the obvious alternative does not work.

> **Re-checked against the code for 0.3.0.** The recorder uploads to a
> self-hosted Veyso at an address the user types, with no account and no
> credential. Several earlier answers described a hosted service and had become
> false — a false answer here is what gets an extension taken down, so the diff
> is worth reading rather than skimming.

---

## Single purpose description

```
Record a browser tab — its video, its audio, the user's microphone, and the clicks, typing and scrolling that happen in it — and upload the recording together with those interactions to the user's own Veyso server, which turns them into a narrated demo video.

Everything the extension does serves that one purpose. It has no other feature, and it does nothing at all until the user explicitly starts a recording.
```

---

## tabCapture

```
The core function. When the user presses "Start recording", this captures the video and audio of the single tab they selected.

A tab is captured rather than the whole screen for two reasons. It keeps everything else on the user's display out of the recording, and it means an interaction's on-screen coordinates map exactly onto the video frame — which is what lets the finished video zoom to the button that was actually clicked. A desktop capture would make that mapping impossible.
```

## audioCapture

```
Records the user's spoken narration through the microphone they choose.

That narration is the input to the whole product: Veyso transcribes it, rewrites it into a script the user can edit, and speaks the result in a synthesised voice. A recording made without it produces a silent video with no script to work from. The user can select "No microphone" to decline this entirely, and the recording still works.
```

## offscreen

```
A Manifest V3 service worker has no DOM and is terminated when idle, so it cannot own a MediaRecorder — the recorder would be destroyed mid-recording.

The offscreen document exists solely to host that MediaRecorder for the lifetime of the recording. It renders nothing, is created when recording starts, and is closed when the recording stops.
```

## storage

```
Three things:

- The Veyso server address the user typed, so it is not asked for again.
- The microphone the user chose, so it is not asked for again.
- The state of a recording in progress, in chrome.storage.session, so a recording survives Chrome suspending the service worker partway through. Without this a long recording would be lost.

Session state is cleared when the browser closes. Removing the extension clears everything.
```

## scripting

```
The toolbar click injects the recording panel into the page the user is looking at, so the controls appear in the tab being recorded rather than in a window that covers it.

Injected rather than messaged, because a content script keeps running whichever version was loaded when its tab opened — so every tab already open at install or update would silently ignore a message this version sends. Injecting guarantees the code that runs is the code that shipped.

It is scoped by activeTab: one tab, at the one click, granted by the click itself. Nothing is injected into any tab the user has not clicked on.
```

## activeTab

```
Grants access to the one tab the user has chosen at the moment they click the toolbar button, which is what permits the panel to be injected and tab capture to begin from that gesture.

It is scoped to that single tab and that single user action, and it is what lets the extension work without holding the "tabs" permission — the extension cannot read the URL or title of any other tab.
```

## Host permission justification

```
The extension declares optional host permissions for http and https and requests none at install. When the user types the address of their own Veyso server and presses Save, it asks Chrome for access to that one origin, which is where recordings are uploaded. Nothing else is reachable, and there is nowhere else a recording can be sent.

The content script matches http://*/* and https://*/* because the user may record any site, so the interaction observer has to be able to run wherever they choose to demo. It is inert until a recording is explicitly started; it records only the timing, position and visible label of controls the user interacts with, and it never reads the contents of any field. On the configured Veyso address it additionally answers a version check so the web app can tell the extension is installed.
```

---

## Are you using remote code?

**No, I am not using remote code.**

Everything executable ships inside the package: `background.js`, `content.js`,
`connection.js`, `popup.js`, `panel.js` and `offscreen.js`. There is no `eval`,
no `new Function`, no `importScripts`, no remote module import, no external
`<script src>` and no relaxed content security policy.

`panel.js` is injected with `chrome.scripting.executeScript`, but it is a file
inside the package — `files: ["panel.js"]`, not a string of code — which is not
remote code. The only network calls are `fetch` to the Veyso address the user entered, and
they carry data, not code.

---

## Data collection — which types to tick

**Website content** — tick.

> The recording of the chosen tab, and the visible labels and on-screen
> positions of the controls interacted with in it.

**User activity** — tick.

> Clicks, typing events and scrolling within the recorded tab. The _fact_ of
> typing is recorded; never the characters typed.

**Authentication information** — do not tick. The extension stores no
credential: there is no account, no sign-in and no token. The only thing kept
is the server address the user typed.

**Do not tick — personally identifiable information.** The extension never reads
a name, an email address or any identifier. There is no account. Anything visible on
screen during a recording is part of the tab's own content and is disclosed
above as website content — the same position any screen recorder is in.

**Do not tick — health, financial, personal communications, location, web
history.** None are collected. The extension holds no `tabs` permission and
cannot see the URLs of tabs the user has not chosen to record.

---

## Certifications — all three still true

The dashboard's three checkboxes, and why each is honest given that recordings
now leave the user's machine:

1. **Not sold or transferred to third parties, outside of the approved use
   cases.** Nothing is sold, ever. The recording is transferred to the Veyso server the user
   entered, and from there to whichever providers that install is configured to
   transcribe, describe and narrate it with — which the policy's own list of
   permitted transfers covers as "necessary to provide or improve the single
   purpose of the extension". There is no transfer to anybody who is not doing
   part of the job the user asked for.
2. **Not used or transferred for purposes unrelated to the single purpose.**
   There is no analytics, telemetry or crash reporting in the extension at all,
   and nothing is used for advertising or profiling.
3. **Not used to determine creditworthiness or for lending.** No.

---

## Privacy policy URL

```
https://veyso.io/privacy
```

The store requires a public URL. [`PRIVACY.md`](PRIVACY.md) in this folder is
the extension-specific policy — what the code touches inside the browser — so
the page at that URL must restate it. Keep the two in step.
