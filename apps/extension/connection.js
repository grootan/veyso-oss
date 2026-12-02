/**
 * Which Veyso this browser records into.
 *
 * Veyso is something you run yourself, so the extension has no fixed address:
 * it records into whatever server the popup was pointed at. There is nothing to
 * pair; the address is the whole of the connection.
 *
 * The popup and the service worker both need it and neither may own it: a popup
 * is destroyed the moment it loses focus, and a worker is killed when idle. It
 * lives in `chrome.storage.local`, and this module is the only thing that reads
 * or writes it.
 */

/** Where a fresh install looks: the address `docker compose up` serves on. */
export const DEFAULT_SERVER_ORIGIN = "http://localhost:8080";

const KEY = "serverOrigin";

/** @returns {Promise<string>} An origin with no trailing slash. */
export async function getServerOrigin() {
  const stored = await chrome.storage.local.get(KEY);
  return stored[KEY] ?? DEFAULT_SERVER_ORIGIN;
}

/**
 * Normalises what was typed to an origin and remembers it.
 *
 * Only the origin is kept: a pasted `http://host:8080/projects/abc/` points at
 * the same server as `http://host:8080`, and a path left on would end up in
 * front of every API route.
 *
 * @param {string} origin
 * @returns {Promise<void>} Rejects when it is not an http(s) address.
 */
export async function setServerOrigin(origin) {
  await chrome.storage.local.set({ [KEY]: parseOrigin(origin) });
}

/** @returns {string} */
export function parseOrigin(input) {
  let url;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    throw new Error("Enter an address like http://localhost:8080.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The address must start with http:// or https://.");
  }
  return url.origin;
}

/**
 * A fetch against the configured server.
 *
 * Every call the recorder makes goes through here, so the address is read in
 * one place and a failure reads the same wherever it happens.
 */
export async function apiFetch(path, init = {}) {
  const origin = await getServerOrigin();
  const response = await fetch(`${origin}${path}`, init);

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      message = (await response.json()).error ?? message;
    } catch {
      /* a non-JSON body still has a usable status */
    }
    throw new Error(message);
  }

  return response.status === 204 ? null : response.json();
}

/**
 * What the popup says about the server it is pointed at.
 *
 * Asks the server rather than assuming, because "Sending to" an address with
 * nothing listening is the most common way for a first recording to be lost.
 * Gives up after a few seconds, so an address that never answers reads as
 * unreachable rather than leaving the line blank.
 *
 * @param {string} origin
 * @param {number} [timeoutMs]
 * @returns {Promise<{ reachable: boolean, text: string }>}
 */
export async function serverStatus(origin, timeoutMs = 4000) {
  try {
    const response = await fetch(`${origin}/api/recorder/ping`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(String(response.status));
    return { reachable: true, text: `Sending to ${origin}` };
  } catch {
    return { reachable: false, text: `Can't reach Veyso at ${origin}. Is it running?` };
  }
}
