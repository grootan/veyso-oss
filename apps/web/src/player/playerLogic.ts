/** The player's rules that are not drawing: kept apart so the root tests can run them without a browser. */
import type { PublicShare, ShareLanguage } from "./types.js";

type Store = Pick<Storage, "getItem" | "setItem"> | null;

export function parsePlayerPath(pathname: string): { surface: "link" | "embed"; slug: string } | null {
  const match = /^\/(v|e)\/([A-Za-z0-9]{10})\/?$/.exec(pathname);
  if (!match) return null;
  return { surface: match[1] === "e" ? "embed" : "link", slug: match[2]! };
}

const newId = (): string => globalThis.crypto.randomUUID();

/** One random id per browser, no identity; a new one per load when storage is blocked. */
export function viewerId(storage: Store, make: () => string = newId): string {
  try {
    const kept = storage?.getItem("veyso-viewer");
    if (kept) return kept;
    const id = make();
    storage?.setItem("veyso-viewer", id);
    return id;
  } catch {
    return make();
  }
}

export function readGateToken(storage: Store, slug: string): string | null {
  try {
    return storage?.getItem(`veyso-gate:${slug}`) ?? null;
  } catch {
    return null;
  }
}

export function saveGateToken(storage: Store, slug: string, token: string): void {
  try {
    storage?.setItem(`veyso-gate:${slug}`, token);
  } catch {
    // Asked again next time; nothing else depends on it.
  }
}

export const resumeAt = (time: number, newDuration: number): number =>
  Number.isFinite(newDuration) && newDuration > 0 ? Math.min(time, newDuration) : time;

export const shouldCountView = (playedSeconds: number, counted: boolean): boolean => !counted && playedSeconds >= 3;

/** `?autoplay=1` on the page address: start muted and play. */
export const wantsAutoplay = (search: string): boolean => new URLSearchParams(search).get("autoplay") === "1";

const isText = (value: unknown): value is string => typeof value === "string";

function parseLanguage(raw: unknown): ShareLanguage | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Record<string, unknown>;
  if (!isText(l.code) || !isText(l.nativeName)) return null;
  if (l.direction !== "ltr" && l.direction !== "rtl") return null;
  if (l.video !== null && !isText(l.video)) return null;
  if (!Array.isArray(l.cues)) return null;
  const cues = l.cues.filter(
    (c): c is ShareLanguage["cues"][number] =>
      !!c &&
      typeof c === "object" &&
      isText((c as Record<string, unknown>).id) &&
      isText((c as Record<string, unknown>).text) &&
      Number.isFinite((c as Record<string, unknown>).start) &&
      Number.isFinite((c as Record<string, unknown>).end),
  );
  return { code: l.code, nativeName: l.nativeName, direction: l.direction, video: l.video, cues };
}

/**
 * What the share route answered, checked by hand rather than trusted: null
 * when it is not a share the player can show — no languages, or an English
 * with no video when there is no gate holding it back.
 */
export function parseShare(json: unknown): PublicShare | null {
  if (!json || typeof json !== "object") return null;
  const s = json as Record<string, unknown>;
  if (!isText(s.title) || (s.poster !== null && !isText(s.poster))) return null;
  if (!Number.isFinite(s.durationSeconds)) return null;
  if (typeof s.subtitlesWhenMuted !== "boolean" || typeof s.emailGate !== "boolean") return null;
  if (!Array.isArray(s.languages) || s.languages.length === 0) return null;
  const languages: ShareLanguage[] = [];
  for (const raw of s.languages) {
    const language = parseLanguage(raw);
    if (!language) return null;
    languages.push(language);
  }
  if (!s.emailGate && !languages[0]!.video) return null;
  return {
    title: s.title,
    poster: s.poster,
    durationSeconds: s.durationSeconds as number,
    startIn: s.startIn === "source" ? "source" : "viewer",
    subtitlesWhenMuted: s.subtitlesWhenMuted,
    emailGate: s.emailGate,
    madeWith: true,
    languages,
  };
}

export const NOT_AVAILABLE = "This video isn't available";
export const NOT_LOADED = "Couldn't load this video. Try again in a moment.";

/** A 404 is the share's answer; anything else (a limit, the server, the network: null) may pass. */
export const loadFailure = (status: number | null): string => (status === 404 ? NOT_AVAILABLE : NOT_LOADED);

/** Whether captions come on at the first play: muted, the owner asked for it, and there is something to show. */
export const captionsOnStart = (input: {
  muted: boolean;
  subtitlesWhenMuted: boolean;
  hasCues: boolean;
  ccOn: boolean;
}): boolean => input.ccOn || (input.muted && input.subtitlesWhenMuted && input.hasCues);
