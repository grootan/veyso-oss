# Privacy Policy — Veyso Recorder

_Last updated: 1 December 2026_

This covers the Chrome extension: what it touches inside your browser and what
leaves it. Veyso is software you run yourself, so everything that happens **after** a
recording is uploaded — which AI providers see which parts of it, and how long
any of it is kept — is decided by the install you pointed the extension at.

## The short version

The recorder captures the tab you choose and uploads it to the Veyso address you
entered in its popup (`http://localhost:8080` until you change it). There is no
account and no sign-in, and the extension holds no credential.

The extension itself has no analytics, no telemetry, no crash reporting and no
advertising. It reports nothing about you to anyone; what it sends is your
recording, to your own Veyso, because that is the thing you asked it to do.

## What leaves your browser

Only when you press **Stop**, and only then. Three requests, all to
the Veyso address you entered:

| What                                                                                              | Where it goes                    |
| ------------------------------------------------------------------------------------------------- | -------------------------------- |
| A project name — the one you typed, or "Screen recording"                                         | `POST /api/projects`             |
| The interaction events: clicks, typing events and scrolls                                         | `POST /api/projects/:id/actions` |
| The recording: one WebM of the tab's video, the tab's audio, and your microphone if you chose one | `POST /api/projects/:id/upload`  |

Each interaction event carries the time it happened, the position and size of
the element on screen as a fraction of the viewport, and a short label
describing it. Nothing else.

After that, Veyso's policy takes over: the audio is transcribed, frames are
described, a script is written and spoken, by the providers your install is
configured with.

## What it deliberately does not capture

**The recorder never reads what you type.** A label comes only from a control's
visible caption, `aria-label`, `placeholder`, `title`, `alt` or `name` — never
from the contents of a field.

This matters most for passwords. A password field shows dots but holds the
password in its value, so reading values indiscriminately would capture in
plaintext exactly what the page took care to hide, including a password a
manager filled in for you. The one exception is a button, where the value _is_
the visible caption ("Save").

A typed password therefore produces the label `input`. A typed email address in
a field labelled "Work email" produces `Work email`. This is not a promise about
intent — it is checked by `apps/extension/test/privacy.mjs`, which must pass
before the extension can be packaged.

**The video captures whatever was on screen.** If a customer's name, an invoice
number or a staging banner was visible, it is in the file, exactly as it would
be with any other screen recorder. Veyso can blur regions afterwards, but it
cannot know what is sensitive unless you tell it.

## What is stored in the browser

`chrome.storage.local` — kept until you remove the extension:

- **The server address** you entered, so it does not have to ask again.
- **The microphone you chose**, so it does not have to ask again.

`chrome.storage.session` — cleared when the browser closes:

- The state of a recording in progress, and whether the toolbar button is armed for
  a particular project. A Manifest V3
  service worker is killed when idle, so without this a long recording would not
  survive its own worker being suspended.

Removing the extension clears everything.

## Which pages it runs on, and what it does there

A content script runs on `http` and `https` pages, because you may record any
site and the observer has to be able to run wherever you choose to demo. It does
two things, and neither of them is watching you browse:

- **It is inert until a recording starts.** No clicks are read, nothing is
  buffered, nothing is sent. Starting a recording is the switch.
- **On your Veyso's own pages only** — the address you entered, plus loopback
  addresses used when developing Veyso itself — it answers a version check so
  the app can tell the extension is installed, and listens for the app naming a
  project to record into. A page that is not your Veyso is ignored.

The toolbar click injects the recording panel into the page you are looking at.
That is scoped by `activeTab`: one tab, at the one click, granted by the click
itself. The extension cannot see the URLs of your other tabs — it does not hold
the `tabs` permission that would allow that.

## What is never collected

- No analytics, telemetry, crash reporting or usage statistics, in the extension
- No advertising or tracking identifiers, and no cross-site tracking
- No browsing history, and no access to tabs you have not chosen to record
- Nothing is sold to anybody, and nothing is shared for advertising

Your recording **is** sent onward by your Veyso to whichever providers it is
configured to transcribe, describe and narrate it, which is a different thing
from the sentence above.

## Your control

- Recording only ever starts from a click inside the extension, and Chrome shows
  its own indicator for the whole time a tab is being captured
- Choosing "No microphone" excludes audio input entirely, and the recording
  still works
- Deleting a project in Veyso removes the recording and everything derived from
  it
- The recording lives on the server you chose, so you hold it and can delete it

## Permissions

Each permission and the feature it enables is listed in
[`PRIVACY-FORM.md`](PRIVACY-FORM.md), which is the same text submitted to the
Chrome Web Store.

## Contact

Privacy questions about the extension go to <support@veyso.io>. A person reads
it. Security issues should be reported privately to the same address.
