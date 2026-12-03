import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "@veyso/core";
import { settingsKey } from "@veyso/database";

/**
 * A short-lived link to one project's languages zip.
 *
 * The zip is too big to fetch into the page and save from memory, so the page
 * is given a link that names the project, the version and when it expires,
 * signed with the server's own secret, and the browser simply navigates to it.
 * The link proves what it is for and nothing else: another project, another
 * version, or a later time breaks the signature.
 *
 * Signed with a key derived from the settings key (`SETTINGS_SECRET`, or the
 * generated key file), so there is no new secret to configure, and the
 * derivation keeps signatures apart from what that key encrypts.
 */

/** How long an issued link works: long enough to click, short enough not to be shared. */
export const ZIP_LINK_SECONDS = 5 * 60;

/** The length, in bytes, of the settings key and of the key derived from it. */
const KEY_BYTES = 32;

/**
 * The key links are signed with, derived from the settings key. Refused —
 * a 500, never a link — when either is not 32 bytes: a key file that is not
 * hex reads as a short (even empty) key, and a link signed with that would be
 * forgeable. Failing closed means no link is issued and none is accepted.
 */
function signingKey(): Buffer {
  const secret = settingsKey();
  const derived =
    secret.length === KEY_BYTES ? createHmac("sha256", secret).update("veyso:languages-zip-link").digest() : null;
  if (!derived || derived.length !== KEY_BYTES) {
    console.error(
      `[download-link] the settings key is ${secret.length} bytes, not ${KEY_BYTES}; no link is signed or accepted`,
    );
    throw new SigningKeyError();
  }
  return derived;
}

/** The server's key is unusable; a configuration fault, not the customer's. */
export class SigningKeyError extends AppError {
  constructor() {
    super("Download links are not available right now", 500, "signing_key_invalid");
  }
}

function signature(projectId: string, version: string | undefined, expires: number): string {
  return createHmac("sha256", signingKey())
    .update(`${projectId}\n${version ?? ""}\n${expires}`)
    .digest("base64url");
}

/** The link, and when it stops working. */
export function signZipLink(
  projectId: string,
  version: string | undefined,
  now = Date.now(),
): { url: string; expiresAt: string } {
  const expires = Math.floor(now / 1000) + ZIP_LINK_SECONDS;
  const query = new URLSearchParams({
    ...(version ? { version } : {}),
    expires: String(expires),
    signature: signature(projectId, version, expires),
  });
  return {
    url: `/api/projects/${projectId}/languages/signed.zip?${query.toString()}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

/** Whether a link was issued by this server for this project and version, and has not expired. */
export function verifyZipLink(
  projectId: string,
  version: string | undefined,
  expires: string | undefined,
  given: string | undefined,
  now = Date.now(),
): boolean {
  if (!expires || !given || !/^\d{1,12}$/.test(expires)) return false;
  const at = Number(expires);
  if (at * 1000 < now) return false;
  const expected = Buffer.from(signature(projectId, version, at));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
