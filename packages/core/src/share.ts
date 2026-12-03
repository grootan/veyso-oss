/**
 * The rules a shared video lives by, kept pure so the API, the player and the
 * tests read the same ones.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const SLUG_LENGTH = 10;
/** The largest multiple of 62 a byte can hold; a byte at or above it would favour the first letters. */
const UNBIASED = 248;

const cryptoBytes = (bytes: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(bytes));

/** A new share slug: about 59 bits, so a link cannot be guessed. */
export function newSlug(random: (bytes: number) => Uint8Array = cryptoBytes): string {
  let slug = "";
  while (slug.length < SLUG_LENGTH) {
    for (const byte of random(SLUG_LENGTH * 2)) {
      if (byte >= UNBIASED) continue;
      slug += ALPHABET[byte % ALPHABET.length];
      if (slug.length === SLUG_LENGTH) break;
    }
  }
  return slug;
}

export const isSlug = (value: string): boolean => /^[A-Za-z0-9]{10}$/.test(value);

/** Trimmed and lower-cased, or null when it is not shaped like an address. */
export function normaliseEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/**
 * Which language the player starts in: `?lang` when the share has it, then the
 * viewer's own languages by primary subtag when the owner allows it, then the
 * English (`available[0]`).
 */
export function startLanguage(input: {
  asked: string | null;
  preferred: readonly string[];
  startIn: "viewer" | "source";
  available: readonly string[];
}): string {
  const { asked, preferred, startIn, available } = input;
  const english = available[0] ?? "en";
  const wanted = asked?.toLowerCase();
  if (wanted && available.includes(wanted)) return wanted;
  if (startIn === "viewer") {
    for (const tag of preferred) {
      const primary = tag.split("-")[0]?.toLowerCase();
      if (primary && available.includes(primary)) return primary;
    }
  }
  return english;
}

/** The furthest point a view reached: never backwards, never past the end, never from a bad number. */
export function nextWatched(stored: number, sent: number, durationSeconds: number): number {
  if (!Number.isFinite(sent) || sent < 0) return stored;
  return Math.max(stored, Math.min(sent, durationSeconds));
}

export interface ViewRow {
  viewerId: string;
  surface: "link" | "embed";
  language: string;
  watchedSeconds: number;
  durationSeconds: number;
}

export interface ShareStats {
  views: number;
  uniqueViewers: number;
  /** 0 to 100, rounded. */
  averagePercent: number;
  /** How many views reached each quarter; 100 is within 2 seconds of the end. */
  reached: { 25: number; 50: number; 75: number; 100: number };
  byLanguage: Record<string, number>;
  bySurface: { link: number; embed: number };
}

const fractionOf = (view: ViewRow): number =>
  view.durationSeconds > 0 ? Math.min(1, view.watchedSeconds / view.durationSeconds) : 0;

export function shareStats(views: readonly ViewRow[]): ShareStats {
  const reached = { 25: 0, 50: 0, 75: 0, 100: 0 };
  const byLanguage: Record<string, number> = {};
  const bySurface = { link: 0, embed: 0 };
  let total = 0;
  for (const view of views) {
    const fraction = fractionOf(view);
    total += fraction;
    if (fraction >= 0.25) reached[25] += 1;
    if (fraction >= 0.5) reached[50] += 1;
    if (fraction >= 0.75) reached[75] += 1;
    if (view.durationSeconds > 0 && view.watchedSeconds >= view.durationSeconds - 2) reached[100] += 1;
    byLanguage[view.language] = (byLanguage[view.language] ?? 0) + 1;
    bySurface[view.surface] += 1;
  }
  return {
    views: views.length,
    uniqueViewers: new Set(views.map((view) => view.viewerId)).size,
    averagePercent: views.length > 0 ? Math.round((total / views.length) * 100) : 0,
    reached,
    byLanguage,
    bySurface,
  };
}

export interface LeadRow {
  email: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  views: number;
  furthestPercent: number;
  language: string;
}

/** One cell: a formula opener (or a tab or return before one) is defused, and a comma, quote or line break is quoted. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function leadsCsv(leads: readonly LeadRow[]): string {
  const rows = leads.map((lead) =>
    [
      lead.email,
      lead.firstSeenAt.toISOString(),
      lead.lastSeenAt.toISOString(),
      String(lead.views),
      String(lead.furthestPercent),
      lead.language,
    ]
      .map(cell)
      .join(","),
  );
  return ["email,first_watched,last_watched,views,furthest_percent,language", ...rows, ""].join("\r\n");
}
