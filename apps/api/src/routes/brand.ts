import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Prisma, jobQueue, prisma, readBrandKit } from "@veyso/database";
import {
  AppError,
  assetKeySchema,
  brandCandidates,
  brandFromCandidates,
  generatedVideoMaxSeconds,
  hasUsablePageText,
  launchTemplates,
  matchFont,
  launchPageSeconds,
  pickLaunchTemplate,
  readablePageText,
  wordmarkFor,
  type LaunchJobPayload,
  isLogoBigEnough,
  isLogoMimeType,
  logoDataUri,
  logoExtension,
  parseDataUri,
  maxLogoBytes,
  minLogoPixels,
  sanitizeSvg,
} from "@veyso/core";
import { createStorage } from "@veyso/media";
import { AnthropicSiteLookup, type SiteLookup } from "@veyso/providers";
import { createRateLimit } from "../rate-limit.js";

/**
 * Reading a brand kit off the customer's own website.
 *
 * This route exists on the server for two reasons, and only one of them is
 * CORS. The other is that it makes our server fetch a URL a user typed, which
 * is a request forgery primitive unless it is fenced — from inside Fly's
 * network, `http://veyso-api.flycast` and the metadata endpoints are reachable
 * and a browser could never have asked for them. Everything below is that
 * fence.
 *
 * The result is a guess and is returned as one. It is handed to a form for
 * somebody to correct, never saved on their behalf.
 */
const requestSchema = z.object({ website: z.string().trim().min(1).max(300) });

/**
 * What a launch video can be made from.
 *
 * A union rather than two optional fields, so "neither" is not a state
 * anything downstream has to have an opinion about. A described body may carry
 * the site's address as well: that is the summary of a site that could not be
 * read, and the address is only where the film shows its reference. The topic
 * path carries a name because the closing lockup needs one and a sentence
 * does not reliably contain it.
 */
const lengthField = z.number().int().min(10).max(generatedVideoMaxSeconds).optional();

const hexColour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((value) => value.toLowerCase());

/**
 * How a described film is dressed, when somebody chose.
 *
 * Absent is the brand kit, as it always was. An upload is for this film only:
 * a summary written about a site we could not read is often not the
 * workspace's own company, and its logo does not belong in the kit.
 */
/**
 * The key storeBrandLogo hands back: the "brand" prefix, then a uuid, then
 * `logo-<uuid>.<ext>`. A look's key comes from the browser, and the server
 * inlines whatever it names, so it is held to the one shape a logo upload can
 * have rather than to any key storage would accept.
 */
const brandLogoKey = assetKeySchema.refine(
  (key) => /^brand\/[0-9a-f-]{36}-logo-[0-9a-f-]{36}\.[a-z0-9]{2,5}$/i.test(key),
  "not a stored brand logo",
);

/** The four colours a film is drawn in, as a browser sends them: #rrggbb, nothing else. */
const lookColours = z.object({ accent: hexColour, accentAlt: hexColour, background: hexColour, text: hexColour });

export const launchLookSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("upload"),
    logoKey: brandLogoKey,
    colors: lookColours,
  }),
  z.object({ kind: z.literal("kit") }),
  z.object({ kind: z.literal("none") }),
]);

/**
 * A film from a website, and what the customer changed about the site's look.
 *
 * `brand` replaces the site's logo, its colours, or both, for this film only —
 * a site's logo is sometimes a social card or a blurry icon, and its colours
 * sometimes a cookie banner's. Either half left out is the site's own, so a
 * body with no `brand` is read exactly as it always was. Strict on the inside
 * too: a misspelt key is a mistake to refuse, not a change to quietly drop.
 */
export const launchSiteSchema = z.object({
  website: z.string().trim().min(1).max(300),
  templateId: z.string().trim().max(40).optional(),
  seconds: lengthField,
  brand: z.object({ logoKey: brandLogoKey.optional(), colors: lookColours.optional() }).strict().optional(),
});

/**
 * Twenty characters is the floor for a sentence somebody wrote, and it is
 * enforced here rather than by `hasUsablePageText` — that one is tuned to spot
 * a page with no prose in it, and a typed topic sits well below its threshold
 * by nature.
 */
export const launchTopicSchema = z.object({
  name: z.string().trim().min(1).max(60),
  topic: z.string().trim().min(20).max(4000),
  templateId: z.string().trim().max(40).optional(),
  seconds: lengthField,
  /** The site that could not be read, for where the film shows its address. Never fetched. */
  website: z.string().trim().max(300).optional(),
  look: launchLookSchema.optional(),
  /** Who wrote the topic: the customer, or an AI summary they accepted. Logged, not used. */
  source: z.enum(["described", "ai"]).optional(),
});

/**
 * Topic first. zod strips keys it does not know, so a summary that carries
 * the site's address would otherwise match the site schema and be read again —
 * from the site that just refused us. The site schema is strict for the same
 * reason from the other side: a described body that fails its own checks (a
 * short topic, a bad colour) would otherwise fall through to it, lose its
 * extra keys, and be accepted as a site to fetch instead of refused.
 */
const launchRequestSchema = z.union([launchTopicSchema, launchSiteSchema.strict()]);

/** Ten seconds of somebody else's homepage, and no more. */
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
/** Enough to catch a canonical-host redirect; not enough to be led on a chase. */
const MAX_REDIRECTS = 3;
/** Enough to get past a reset and a layout bundle to the one holding the brand. */
const MAX_STYLESHEETS = 4;

/**
 * Looking a company up on the web, for a site that will not let us read it.
 *
 * Each one is a paid model call, so they are fenced: ten an hour is more than
 * anybody trying sites honestly will use. In memory, per machine — the same trade as
 * every other limit here (see rate-limit.ts).
 */
const lookupLimitOptions = { windowMs: 60 * 60_000, perWindow: 10 };
let lookupLimit = createRateLimit(lookupLimitOptions);
let siteLookup: SiteLookup | null = null;

function currentSiteLookup(): SiteLookup {
  if (!siteLookup) {
    // Made on first use, not at import: a deployment with no Anthropic key
    // still starts, and only this route says so.
    const provider = new AnthropicSiteLookup(process.env.ANTHROPIC_API_KEY ?? "");
    siteLookup = (input) => provider.lookup(input);
  }
  return siteLookup;
}

/** Replaces the web lookup, for tests, and starts the hourly count again; null puts it back. */
export function setSiteLookup(next: SiteLookup | null): void {
  siteLookup = next;
  lookupLimit = createRateLimit(lookupLimitOptions);
}

/**
 * Everything that is not the public internet.
 *
 * Checked against the resolved address rather than the hostname, because a
 * hostname is not a promise: a name under somebody else's control can resolve
 * to 127.0.0.1 or to fd00::, and the string tells you nothing.
 */
function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 6) {
    const value = address.toLowerCase();
    if (value === "::1" || value === "::") return true;
    // Unique-local and link-local.
    if (/^f[cd]/.test(value) || value.startsWith("fe80")) return true;
    // IPv4 mapped into v6 gets the v4 rules.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }

  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local, and the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT, which Fly uses
  if (a >= 224) return true; // multicast and reserved
  return false;
}

/**
 * `new URL("http://[::1]/").hostname` keeps the brackets, and `isIP("[::1]")`
 * is 0 — so a literal IPv6 address fell through to the DNS path and was
 * treated as a name. Caught by a test only once DNS was stubbed: before that
 * the lookup of "[::1]" failed and the request was refused as unresolvable,
 * which is the right answer reached by the wrong route.
 */
const bareHost = (hostname: string) => hostname.replace(/^\[|\]$/g, "");

async function assertPublic(rawHostname: string): Promise<void> {
  const hostname = bareHost(rawHostname);
  // `.flycast` and `.internal` are Fly's private names and resolve only inside
  // the network. Named as well as resolved, so the refusal is legible.
  if (/\.(flycast|internal|local|localhost)$/i.test(hostname) || hostname.toLowerCase() === "localhost") {
    throw new AppError("That address is not reachable from the internet", 400, "not_public");
  }

  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new AppError("That address is not reachable from the internet", 400, "not_public");
    }
    return;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    throw new AppError("That domain does not resolve", 400, "unresolvable");
  }

  // Every answer, not the first. A name that resolves to one public address and
  // one private one is the classic way round a check that stops at the first.
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new AppError("That address is not reachable from the internet", 400, "not_public");
  }
}

/**
 * A bare domain is what people type, so one is accepted.
 *
 * The scheme is checked before anything is prepended, not after. Prepending
 * first turned `file:///etc/passwd` into `https://file:///etc/passwd`, which
 * parses cleanly as the host "file" — so the protocol check downstream saw
 * `https:` and passed it, and the refusal never fired.
 */
function asUrl(input: string): URL {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(input)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") {
    throw new AppError("Only http and https addresses can be read", 400, "bad_scheme");
  }

  let url: URL;
  try {
    url = new URL(scheme ? input : `https://${input}`);
  } catch {
    throw new AppError("That does not look like a web address", 400, "bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AppError("Only http and https addresses can be read", 400, "bad_scheme");
  }
  if (!url.hostname) {
    throw new AppError("That does not look like a web address", 400, "bad_url");
  }
  return url;
}

/** The origin of an address that was typed, or empty when it is not one. Never fetched. */
function originOf(website: string): string {
  try {
    return asUrl(website).origin;
  } catch {
    return "";
  }
}

/**
 * Follows redirects by hand, checking each hop.
 *
 * `redirect: "follow"` would check the address the user gave and then let the
 * response send us anywhere, which is the same hole with an extra step.
 */
async function fetchPublicBytes(
  start: URL,
  { accept, maxBytes }: { accept: string; maxBytes: number },
): Promise<{ url: URL; bytes: Uint8Array; contentType: string | null }> {
  let url = start;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertPublic(url.hostname);

    /**
     * A fetch that cannot connect throws a bare TypeError.
     *
     * Left alone it reaches the client as "Something went wrong", which is the
     * least useful thing we could say about somebody else's website being
     * briefly unreachable — and it is the one failure here most likely to be
     * transient and worth trying again. Named instead.
     */
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: "manual",
        headers: {
          // Named honestly. A site that would rather not be read this way can say
          // so, and a server admin looking at a log deserves to know who called.
          "user-agent": "VeysoBrandKit/1.0 (+https://veyso.io)",
          accept,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new AppError(
        timedOut ? `${url.hostname} took too long to answer` : `We could not reach ${url.hostname}`,
        502,
        timedOut ? "site_timeout" : "site_unreachable",
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new AppError("That site redirected us nowhere", 502, "bad_redirect");
      url = new URL(location, url);
      continue;
    }

    if (!response.ok) {
      // The status travels as data, not only in the sentence: a 403 from bot
      // protection and a 500 from a broken site want different words, and the
      // page should not be parsing ours to tell them apart.
      throw new AppError(`That site answered ${response.status}`, 502, "site_error", { status: response.status });
    }

    // Streamed with a cap rather than read whole: `response.text()` on a URL
    // that serves a large file would hold all of it in this process.
    const contentType = response.headers.get("content-type");
    const reader = response.body?.getReader();
    if (!reader) return { url, bytes: new Uint8Array(), contentType };

    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    return { url, bytes: Buffer.concat(chunks), contentType };
  }

  throw new AppError("That site redirected too many times", 502, "too_many_redirects");
}

/** The page and its stylesheets, as text. */
async function fetchPublic(start: URL): Promise<{ url: URL; body: string }> {
  const { url, bytes } = await fetchPublicBytes(start, {
    accept: "text/html,text/css;q=0.9,*/*;q=0.1",
    maxBytes: MAX_BYTES,
  });
  return { url, body: Buffer.from(bytes).toString("utf8") };
}

/** Content types a server gets wrong often enough to be worth sniffing past. */
const VAGUE_TYPES = new Set(["application/octet-stream", "binary/octet-stream", "text/plain", ""]);

const EXTENSION_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

/**
 * The logo, as bytes the video can actually draw.
 *
 * A URL is no use downstream: a generated page runs at an opaque origin in a
 * container with no outbound network, so a logo it would have to fetch is a
 * logo it does not have. It travels inside the page or it does not travel.
 *
 * Returns null rather than throwing, for every failure. A missing logo costs a
 * wordmark; a throw here would cost the whole brand kit, which is the part
 * that mostly worked.
 */
async function resolveOneLogo(logo: string, pageUrl: URL): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(logo, pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  try {
    const response = await fetchPublicBytes(url, { accept: "image/*", maxBytes: maxLogoBytes });
    if (response.bytes.length === 0 || response.bytes.length >= maxLogoBytes) return null;

    // Content-type first, extension only when the server declined to say
    // anything useful. Plenty of static hosts serve an SVG as octet-stream.
    let mime = (response.contentType ?? "").split(";")[0].trim().toLowerCase();
    if (VAGUE_TYPES.has(mime)) {
      const path = response.url.pathname.toLowerCase();
      const extension = Object.keys(EXTENSION_TYPES).find((one) => path.endsWith(one));
      mime = extension ? EXTENSION_TYPES[extension] : mime;
    }
    if (!isLogoMimeType(mime)) return null;
    // A 57-pixel icon is a real logo and useless in a 1920-pixel frame.
    if (!isLogoBigEnough(response.bytes, mime)) return null;

    if (mime === "image/svg+xml") {
      // Somebody else's markup, about to be embedded in a page we render.
      const clean = sanitizeSvg(Buffer.from(response.bytes).toString("utf8"));
      if (!clean.toLowerCase().includes("<svg")) return null;
      return logoDataUri(new Uint8Array(Buffer.from(clean, "utf8")), mime);
    }
    return logoDataUri(response.bytes, mime);
  } catch {
    return null;
  }
}

/** How many of a page's icons are worth a request before giving up. */
const MAX_LOGO_CANDIDATES = 4;

/**
 * The first candidate that is actually usable.
 *
 * A page offers several marks and the best one is not reliably the first: the
 * largest apple-touch-icon may 404 while the next is fine, and an `og:image`
 * is as often a screenshot as a logo. Trying a few in order costs at most four
 * small requests and is the difference between a video with the customer's
 * mark on it and a video without.
 */
/**
 * A site's brand, read from the page and a few of its stylesheets.
 *
 * One reader for the brand kit's "read from website" and for a launch film
 * made from a site, so the film is dressed in what the kit form would have
 * found. The film used to read the page alone, and most sites keep their
 * colours in a stylesheet.
 *
 * A few stylesheets, and only same-origin ones. One was not enough. A
 * framework splits its CSS across several bundles and the first is routinely
 * a reset, so Linear and Stripe both came back with no colours and no typeface
 * at all — not because nothing was there, but because it was in the second
 * file. Still bounded. Every stylesheet on a modern page is a lot of somebody
 * else's bandwidth for a guess, and following a third-party href is the
 * redirect hole again by another name.
 */
async function readSite(url: URL) {
  const page = await fetchPublic(url);
  const sheets: string[] = [];
  for (const match of page.body.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)) {
    if (sheets.length >= MAX_STYLESHEETS) break;
    try {
      const sheetUrl = new URL(match[1], page.url);
      if (sheetUrl.origin !== page.url.origin) continue;
      sheets.push((await fetchPublic(sheetUrl)).body);
    } catch {
      // A stylesheet that will not load only makes the guess worse, never
      // wrong. The page itself is enough to answer with.
    }
  }
  const candidates = brandCandidates(page.body, page.url.toString(), sheets.join("\n"));
  return { page, candidates, brand: brandFromCandidates(candidates) };
}

async function resolveLogo(logos: readonly string[], pageUrl: URL): Promise<string | null> {
  for (const logo of logos.slice(0, MAX_LOGO_CANDIDATES)) {
    const resolved = await resolveOneLogo(logo, pageUrl);
    if (resolved) return resolved;
  }
  return null;
}

/**
 * Keeps a logo where the rest of the system can reach it.
 *
 * Written as a file rather than carried in the kit. The kit is one JSON column
 * on a singleton row that every settings load reads, and a quarter of a
 * megabyte of base64 inside it would be paid for on every one of those reads
 * for a value almost nothing needs. The key is small; the bytes live where
 * `/assets/*` already serves them.
 *
 * No database row either: a brand logo belongs to the workspace, and
 * `VideoAsset` requires a project.
 */
async function storeBrandLogo(bytes: Uint8Array, mimeType: string): Promise<string> {
  const storage = createStorage();
  const reserved = await storage.reserve(`logo-${randomUUID()}.${logoExtension(mimeType)}`, "brand");
  await writeFile(reserved.path, bytes);
  await reserved.commit();
  return reserved.key;
}

/**
 * A stored logo, back as a data URI.
 *
 * The generated page runs with no network at an opaque origin, so a key is no
 * use to it — the bytes have to travel inside the page. Null when the key
 * names nothing, which happens to a kit saved before a storage wipe and must
 * fall back to the scrape rather than fail the signup.
 */
async function readStoredLogo(key: string): Promise<string | null> {
  try {
    const storage = createStorage();
    // Streamed rather than read whole: the same interface serves object
    // storage, where there is no local file to open.
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of await storage.download(key)) {
      size += chunk.length;
      // A logo is capped on the way in; anything bigger stored under this key
      // is not one, and is not worth holding in memory to find that out.
      if (size > maxLogoBytes) return null;
      chunks.push(Buffer.from(chunk as Buffer));
    }
    const bytes = Buffer.concat(chunks);
    const extension = key.split(".").pop()?.toLowerCase();
    const mimeType =
      extension === "svg"
        ? "image/svg+xml"
        : extension === "png"
          ? "image/png"
          : extension === "webp"
            ? "image/webp"
            : "image/jpeg";
    return logoDataUri(new Uint8Array(bytes), mimeType);
  } catch {
    return null;
  }
}

export async function registerBrandRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Sets the workspace logo by hand.
   *
   * The other half of reading one off a website. Plenty of sites have no logo
   * we can use — a shell that renders in JavaScript, an icon too small to put
   * in a 1920-pixel frame, a format we will not embed — and the answer to that
   * cannot be that the launch video simply has no mark on it.
   *
   * A data URI rather than multipart: the browser's own file reader produces
   * one, a logo is small, and it keeps this route the same shape as the value
   * the scrape already hands the form.
   */
  app.post("/api/brand/logo", async (request, reply) => {
    const { dataUri } = z.object({ dataUri: z.string().min(1).max(2_000_000) }).parse(request.body);

    const parsed = parseDataUri(dataUri);
    if (!parsed) throw new AppError("That file could not be read", 400, "bad_logo");
    if (!isLogoMimeType(parsed.mimeType)) {
      throw new AppError("A logo must be an SVG, PNG, WebP or JPEG", 400, "bad_logo_type");
    }
    if (parsed.bytes.length > maxLogoBytes) {
      throw new AppError(`A logo must be under ${Math.round(maxLogoBytes / 1024)}KB`, 400, "logo_too_large");
    }
    if (!isLogoBigEnough(parsed.bytes, parsed.mimeType)) {
      throw new AppError(`A logo must be at least ${minLogoPixels} pixels on its short side`, 400, "logo_too_small");
    }

    // Somebody else's markup if it came off a website, and ours to render
    // either way — sanitised before it is stored, not before it is used.
    const bytes =
      parsed.mimeType === "image/svg+xml"
        ? new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(parsed.bytes)))
        : parsed.bytes;

    const key = await storeBrandLogo(bytes, parsed.mimeType);
    return reply.code(201).send({ logoKey: key, logoUrl: `/assets/${key}` });
  });

  /**
   * What a company makes, from public pages, when its own site refused us.
   *
   * The answer goes to a form for somebody to check and edit; nothing here is
   * made or saved. It is the way past a site that blocks
   * automated readers.
   */
  app.post("/api/launch-video/lookup", async (request) => {
    const { website } = requestSchema.parse(request.body);
    const url = asUrl(website);
    const host = url.hostname.replace(/^www\./, "");
    if (lookupLimit(request.ip)) {
      throw new AppError(
        "That's ten lookups this hour. Describe it yourself, or try again later.",
        429,
        "lookup_limit",
      );
    }

    try {
      const answer = await currentSiteLookup()({
        website: url.origin,
        host,
        signal: AbortSignal.timeout(90_000),
        onUsage: (usage) => {
          request.log.info({ siteLookup: usage, host }, "site lookup usage");
        },
      });
      return answer;
    } catch (error) {
      request.log.warn({ err: error, host }, "site lookup failed");
      throw new AppError(
        "We couldn't look that up just now. Try again, or describe it yourself.",
        502,
        "lookup_failed",
      );
    }
  });

  /**
   * Starts the launch video a new account is given, and returns immediately.
   *
   * The hand-off. Everything expensive — a model writing a page, a sweep, a
   * render — happens on a background job, because it is ten minutes of work
   * and onboarding is the one moment nobody should be made to wait.
   *
   * The scrape happens here rather than in the worker because we are already
   * on the customer's site: fetching it twice is a second request to somebody
   * else's server for data we already have, and it would fail differently if
   * their page changed in between.
   */
  app.post("/api/launch-video", async (request, reply) => {
    const asked = launchRequestSchema.parse(request.body);

    /**
     * A site, or a sentence.
     *
     * The site is the better source when there is one — it carries the words,
     * the colours, the typeface and the logo. A sentence is for a product with
     * no site yet, or one whose site is a shell with nothing readable in it,
     * and then the brand kit is the only thing dressing the film.
     */
    // Narrowed into two values rather than a boolean: a flag does not tell
    // TypeScript which half of the union it is looking at, and the two halves
    // carry different fields. It narrows on `topic`, not `website`: a described
    // brief may carry the site that refused us, and must not be read again.
    const described = "topic" in asked ? asked : null;
    const fromSite = "topic" in asked ? null : asked;
    const look = described?.look ?? null;
    if (described) {
      request.log.info(
        { launchSource: described.source ?? "described", look: look?.kind ?? "kit" },
        "described launch film",
      );
    }

    const site = fromSite ? await readSite(asUrl(fromSite.website)) : null;
    const page = site?.page ?? null;
    const brand = site?.brand ?? null;
    const name =
      (described ? described.name : brand?.name?.trim()) ||
      (page ? page.url.hostname.replace(/^www\./, "") : "Your product");

    /**
     * A site dresses its own film; the kit dresses one described in words.
     *
     * A website is often not the workspace's own — a client's, a product being
     * pitched — and a film about it in the workspace's colours and logo is a
     * film about the wrong company. So given a site, its colours, logo and
     * typeface are this film's, and the kit is neither used nor changed. A
     * site with no usable logo gets a wordmark of its own name rather than
     * somebody else's mark.
     */
    const kit = site ? null : await readBrandKit();
    /**
     * A described film's mark: the one uploaded for it, none at all, or the
     * kit's. An uploaded key that reads nothing — a storage wipe, a stale tab —
     * is a wordmark, not the kit's logo: the customer said this film is not in
     * the kit's dress.
     */
    /**
     * A logo uploaded over the site's, when there is one. A key that reads
     * nothing falls back to the site's own mark, not to a wordmark: unlike a
     * described film, here the fallback is the right company's logo — the one
     * the customer was shown before they replaced it — and a film should not
     * lose its mark to a storage wipe or a stale tab.
     */
    const chosen = fromSite?.brand ?? null;
    const chosenLogo = chosen?.logoKey ? await readStoredLogo(chosen.logoKey) : null;
    const dataUri = site
      ? (chosenLogo ?? (await resolveLogo(site.candidates.logos, site.page.url)))
      : look?.kind === "upload"
        ? await readStoredLogo(look.logoKey)
        : look?.kind === "none"
          ? null
          : kit?.logoKey
            ? await readStoredLogo(kit.logoKey)
            : null;
    // Chosen colours over the site's; the kit's only for a described film.
    const palette = chosen?.colors ?? brand?.colors ?? (look?.kind === "upload" ? look.colors : kit!.colors);
    const logo: LaunchJobPayload["logo"] = dataUri
      ? { kind: "image", dataUri }
      : (wordmarkFor(brand ?? { name: null, titleFont: kit!.titleFont || null, bodyFont: null }, name) as Extract<
          LaunchJobPayload["logo"],
          { kind: "wordmark" }
        >);

    /**
     * The page's own prose, not its meta description — that tag is written for
     * search engines and is as often a keyword list as a sentence. A page that
     * renders entirely in JavaScript yields nothing, and the empty string is
     * carried through deliberately so the prompt takes its "nothing is known"
     * branch rather than describing a loading spinner.
     */
    /**
     * A typed sentence is never discarded; a scraped page can be.
     *
     * `hasUsablePageText` exists to recognise a landing page that is a
     * JavaScript shell — markup with no prose in it — and below its threshold
     * the prompt is told that nothing is known. A sentence somebody wrote is
     * not that. It is short because a sentence is short, and throwing it away
     * for being under a scraper's floor produced a film about nothing from a
     * brief that said exactly what the product does.
     */
    const pageText = page
      ? (() => {
          const scraped = readablePageText(page.body);
          return hasUsablePageText(scraped) ? scraped : "";
        })()
      : (described?.topic ?? "");

    /**
     * The look is settled here, not in the worker.
     *
     * Whether somebody chose one or it was drawn at random, the answer is
     * written onto the job — so the preview can say which film this is and
     * regenerating can deliberately pick a different one. A template decided
     * inside the pipeline is a decision nothing afterwards can see.
     */
    const template = asked.templateId
      ? (launchTemplates.find((one) => one.id === asked.templateId) ?? pickLaunchTemplate())
      : // From a website (in its colours or ones chosen over them) or an
        // upload's chosen colours, a look drawn in them: the fixed-palette
        // ones keep their own whatever the brand.
        pickLaunchTemplate(Math.random, { brandColours: Boolean(site) || look?.kind === "upload" });

    // The site's typeface, when it is one we bundle and can inline into the page.
    const siteFont = brand?.typeface?.rendered ? (matchFont(brand.typeface.name) ?? undefined) : undefined;

    const project = await prisma.project.create({
      data: {
        name: `${name} launch video`,
        kind: "launch",
        // Not `draft`: the dashboard polls while a project is processing, so
        // the card keeps itself current with no new code.
        status: "processing",
      },
    });

    const payload: LaunchJobPayload = {
      website: page ? page.url.origin : described?.website ? originOf(described.website) : "",
      pageSource: site ? "site" : "described",
      name,
      pageText,
      logo,
      templateId: template.id,
      colors: {
        accent: palette.accent,
        background: palette.background,
        text: palette.text,
        accentAlt: palette.accentAlt,
      },
      ...(siteFont ? { siteFont } : {}),
      /**
       * Always written, so nothing downstream falls back to the look's own.
       *
       * What was picked, else the style's own length when the style was
       * chosen (the picker then says "As the style wants"), else the default
       * the picker showed. A style drawn at random changes the look and never
       * the length: drawing the 16-second teaser made "Default (52s)" a
       * 19-second film. Every later version copies this number.
       */
      seconds: asked.seconds ?? (template.id === asked.templateId ? template.seconds : undefined) ?? launchPageSeconds,
    };
    const job = await jobQueue.enqueue({
      projectId: project.id,
      type: "launch",
      payload: payload as unknown as Prisma.InputJsonValue,
      // One attempt. The pipeline already retries the model once and falls
      // back to a simpler film; a whole second run would repeat ten minutes of
      // work that failed for a reason re-running does not change.
      maxAttempts: 1,
    });
    /** The first version. */
    await prisma.launchVersion.create({
      data: {
        projectId: project.id,
        number: 1,
        jobId: job.id,
        request: "First version",
        status: "making",
      },
    });

    return reply.code(202).send({
      projectId: project.id,
      jobId: job.id,
      name,
      foundPageText: pageText.length > 0,
      templateId: template.id,
      templateName: template.name,
      // So a caller can say "we used your logo" or "we could not find one".
      logo:
        logo.kind === "image"
          ? chosenLogo || look?.kind === "upload"
            ? "upload"
            : site
              ? "website"
              : "kit"
          : "wordmark",
    });
  });

  /**
   * Guesses a kit from a website. Never saves one: the answer goes to a form.
   */
  async function readWebsiteForKit(body: unknown) {
    const { website } = requestSchema.parse(body);
    const url = asUrl(website);

    const { page, candidates, brand } = await readSite(url);

    // Added alongside `logo` rather than replacing it: the URL is what the
    // brand-kit form shows as a preview, and the bytes are what a render
    // needs. They answer different questions.
    const logoBytes = await resolveLogo(candidates.logos, page.url);

    /**
     * Stored, not just reported.
     *
     * The form needs something to show and the kit needs something to keep,
     * and those want different things — a data URI renders in an `<img>` now,
     * a key is what survives being saved. Writing the file here means pressing
     * Save stores a reference rather than a quarter of a megabyte of base64 in
     * the settings row.
     *
     * A scrape nobody saves leaves the file behind. It is a few kilobytes and
     * the alternative is a round trip at save time for the common case.
     */
    let logoKey: string | null = null;
    if (logoBytes) {
      const parsed = parseDataUri(logoBytes);
      if (parsed) logoKey = await storeBrandLogo(parsed.bytes, parsed.mimeType).catch(() => null);
    }

    return {
      website: page.url.origin,
      ...brand,
      logoDataUri: logoBytes,
      logoKey,
      logoUrl: logoKey ? `/assets/${logoKey}` : null,
      /**
       * Whether the page said enough to make a film from, by the same test the
       * film uses — so a shell is caught here, with a way forward, rather than
       * ten minutes later as a film about nothing.
       */
      foundText: hasUsablePageText(readablePageText(page.body)),
      // So the form can say how much of this is actually a guess rather than
      // presenting four defaults as though they were read off the site.
      found: {
        colours: candidates.colours.length,
        declaredColour: candidates.declared !== null,
        fonts: candidates.fonts.length,
        logo: brand.logo !== null,
        logoBytes: logoBytes !== null,
      },
    };
  }

  app.post("/api/brand/from-website", async (request) => readWebsiteForKit(request.body));
}
