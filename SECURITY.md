# Security

## Reporting a vulnerability

Please report security issues privately through GitHub's **Report a
vulnerability** button on the Security tab, or by email to the maintainers.
Do not open a public issue.

Include what you did, what happened, and what you expected. We aim to
acknowledge within three working days.

## What this project treats as untrusted

Everything that crosses a boundary: uploaded files and their names, request
bodies, asset keys, timelines saved from the editor, interaction metadata from a
recorder, and **model output**. A language model's JSON is parsed and validated
against a schema like any other external input; a response that does not match
is rejected rather than stored.

## Controls

**Path traversal.** Asset keys are matched against a strict pattern and then the
resolved filesystem path is verified to sit inside the storage root. Both checks
run on every read: the pattern catches the obvious attempts, the containment
check catches anything that gets past it. Internal paths are never returned to a
client — assets are addressed by key and served through the API.

**Command injection.** FFmpeg and FFprobe are spawned with an argument array and
`shell: false`. No user-supplied value is ever concatenated into a command
string. Arguments containing a null byte are rejected before the spawn.

**Uploads.** MIME type is checked against an allow-list, size against
`MAX_UPLOAD_SIZE_MB`, and duration against `MAX_VIDEO_DURATION_SECONDS` once the
file has been probed. Filenames are reduced to a printable stem and given a UUID
prefix, so the stored name is never attacker-controlled.

**Resource exhaustion.** Upload size, video duration, render duration, scene
count, action count, caption count and transcript length are all bounded and
configurable. Renders run one at a time by default and are queued, never
performed inside a request.

**Rendered content.** Colours, easing names and transition types reaching inline
styles are constrained to enumerations or narrow patterns, so a stored timeline
cannot inject CSS. Coordinates are normalised and clamped to the frame.

**Secrets.** Provider keys are read from the environment on the server only.
They are never written to the database, never logged, never returned by an
endpoint, and never reach the browser. The web bundle contains no key material —
the portal talks only to this API.

**Errors.** Deliberately raised errors carry a safe message and a status code.
Anything else becomes a generic 500; stack traces and driver messages stay in
the server log.

## Authentication

There is none. Veyso is a single-user, self-hosted app with no accounts and no
login, and every project is visible to anyone who can reach it. Docker Compose
therefore binds the web app, the API and the site to `127.0.0.1` only, so a
default install is reachable from the machine it runs on and from nowhere else.

To share it, put it behind your own authenticating reverse proxy (OIDC, basic
auth) or a VPN, and leave the published ports on `127.0.0.1`. Do not expose the
ports directly to a network you do not trust.

The browser extension sends recordings to the address saved in its popup. It
carries no token; press **Save** once in the popup so Chrome grants it access to
that address.

**Other websites.** A page you visit in the same browser could otherwise call
`localhost` on your behalf, so the API grants CORS only to the browser
extension (`chrome-extension://`) and to origins you list in `CORS_ORIGIN`; the
app itself is same-origin and needs none. A write (POST, PUT, PATCH, DELETE)
carrying another site's `Origin` is refused with a 403, and so is any request
whose `Host` is not `localhost`, `127.0.0.1`, `::1` or a hostname listed in
`ALLOWED_HOSTS` — which is what stops DNS rebinding. Serving Veyso under your
own name, e.g. behind your reverse proxy, means adding that name to
`ALLOWED_HOSTS` and having the proxy forward the Host header
(`proxy_set_header Host $host`); if it cannot, set `CORS_ORIGIN` to your public
origin instead, or writes get a 403 `origin_not_allowed`. Running natively, the API listens on `127.0.0.1` (`HOST`).

`/assets/*` is open, because a `<video src>` cannot carry an `Authorization`
header — asset keys are UUIDs, so media is **unguessable rather than
protected**. On object storage the API answers with a short-lived signed URL.
Treat a leaked asset URL as a leaked asset.

The languages zip (`/api/projects/:id/languages/signed.zip`) is reached with an
HMAC-signed link, because the browser navigates to it to save it as it streams.
The link is issued by a route that checks the project, and carries an HMAC over
the project, the version and an expiry five minutes out, keyed from the settings
key. A leaked link works for those five minutes and for nothing else.

## What is not covered

Rate limiting is absent. Provider calls cost money, and an open endpoint
that triggers them is a bill waiting to happen.

## Container images

Base images accumulate CVEs between releases. Rebuild and redeploy regularly
rather than pinning an image indefinitely, and scan what you ship. Production
containers run as a non-root user with no new privileges, all capabilities
dropped, and a read-only root filesystem.
