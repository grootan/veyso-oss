import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POLICIES } from "../apps/site/src/legal/content.js";
import { QUESTIONS } from "../apps/site/src/sections/Faq.js";
import { graphFor } from "../apps/site/src/seo/StructuredData.js";
import { headFor } from "../apps/site/src/seo/head.js";
import { SITE_ORIGIN, canonicalFor } from "../apps/site/src/siteOrigin.js";

/**
 * What a crawler is handed, checked as files rather than as intentions.
 *
 * Every failure this guards against was silent, and that is the only reason
 * the tests are worth the lines. A browser renders the site perfectly with a
 * `robots.txt` that returns HTML, an `og:image` on a domain that does not
 * resolve, and a sitemap that does not exist — nobody clicking around would
 * ever see any of it.
 *
 * The one that actually happened: every Open Graph tag pointed at veyso.com
 * for as long as the site had been up. The comment beside them warned they
 * would need changing if the domain moved. It moved.
 */

const site = join(import.meta.dirname, "..", "apps", "site");

/**
 * Missing is a failure, not a crash.
 *
 * Read at module scope this threw during collection, and vitest reported "no
 * tests" — which is what a deleted `robots.txt` looked like when I checked
 * these tests against the bug they exist for. A suite that vanishes instead of
 * failing is worse than no suite: it is green-adjacent.
 */
const read = (...parts: string[]): string => {
  const path = join(site, ...parts);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

describe("robots.txt", () => {
  const robots = read("public", "robots.txt");

  it("exists as a real file, so nginx does not fall through to index.html", () => {
    // The bug: `try_files $uri $uri/ /index.html` served the marketing page
    // with `content-type: text/html` to anything asking for crawl rules. A
    // file on disk is what makes `try_files $uri` match first, and the `.txt`
    // extension is what gets the content type right.
    expect(existsSync(join(site, "public", "robots.txt"))).toBe(true);
    expect(robots.startsWith("<!doctype")).toBe(false);
  });

  it("lets everything in", () => {
    expect(robots).toMatch(/^User-agent: \*$/m);
    expect(robots).toMatch(/^Allow: \/$/m);
    expect(robots).not.toMatch(/^Disallow: \/$/m);
  });

  it("names the answer engines rather than leaving them to the wildcard", () => {
    // Not redundant: a crawler that finds its own group ignores the `*` group
    // entirely, so these are what stop a future blanket rule from excluding
    // the engines Veyso most wants to be quoted by.
    for (const bot of ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "ClaudeBot", "GPTBot", "Google-Extended"]) {
      expect(robots).toMatch(new RegExp(`^User-agent: ${bot}$`, "m"));
    }
  });

  it("points at the sitemap, on the canonical domain", () => {
    expect(robots).toContain(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`);
  });
});

describe("sitemap.xml", () => {
  const sitemap = read("public", "sitemap.xml");
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);

  it("is XML, not the marketing page", () => {
    expect(sitemap.startsWith("<?xml")).toBe(true);
    expect(sitemap).toContain("http://www.sitemaps.org/schemas/sitemap/0.9");
  });

  it("lists every address the site answers, and only those", () => {
    // Tied to POLICIES rather than written out, so adding a fourth policy
    // without adding it here fails instead of quietly shipping a page no
    // crawler is told about. Nothing links prominently to the policies, which
    // is exactly why they need to be in the sitemap.
    const expected = ["/", ...POLICIES.map((policy) => `/${policy.slug}`)].sort();
    expect(locations.map((url) => new URL(url).pathname).sort()).toEqual(expected);
  });

  it("uses absolute URLs on the canonical domain", () => {
    // A <loc> that does not match the host serving the sitemap is ignored.
    expect(locations.length).toBeGreaterThan(0);
    for (const url of locations) expect(url.startsWith(`${SITE_ORIGIN}/`)).toBe(true);
  });
});

describe("index.html", () => {
  const html = read("index.html");

  /** Tag values, not raw text — the file talks *about* the old domain in a comment. */
  const content = (property: string): string | undefined =>
    html.match(new RegExp(`<meta\\s+(?:property|name)="${property}"[^>]*content="([^"]+)"`))?.[1] ??
    html.match(new RegExp(`content="([^"]+)"[^>]*(?:property|name)="${property}"`))?.[1];

  it("names the domain that actually resolves", () => {
    // veyso.com does not resolve. This is the whole finding.
    for (const property of ["og:url", "og:image", "twitter:image"]) {
      const value = content(property);
      expect(value, `${property} is missing`).toBeDefined();
      expect(value!.startsWith(SITE_ORIGIN), `${property} is ${value}`).toBe(true);
    }
  });

  it("carries a canonical tag for the router to point at this page", () => {
    const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]*)"/)?.[1];
    expect(canonical).toBeDefined();
    // The static value is the homepage's, which is correct for the homepage and
    // is rewritten per route at render. It must never be a bare origin with a
    // path, which would claim every page is a duplicate of that one.
    expect(canonical).toBe(canonicalFor("/"));
  });

  it("names an og:image that exists", () => {
    // A renamed brand file leaves a card that renders as a broken image, which
    // looks worse than no card at all.
    const url = content("og:image")!;
    expect(existsSync(join(site, "public", new URL(url).pathname))).toBe(true);
  });
});

describe("canonicalFor", () => {
  it("is self-referencing, never the homepage", () => {
    // The failure worth preventing: one canonical pointing at `/` from every
    // page tells a search engine the policies are duplicates and should be
    // dropped. A wrong canonical is worse than none.
    expect(canonicalFor("/privacy")).toBe("https://veyso.io/privacy");
    expect(canonicalFor("/terms")).toBe("https://veyso.io/terms");
  });

  it("gives one address to the slashed and unslashed forms", () => {
    // nginx serves both, and `policyForPath` already treats them as one page.
    expect(canonicalFor("/privacy/")).toBe(canonicalFor("/privacy"));
    expect(canonicalFor("/")).toBe("https://veyso.io/");
    expect(canonicalFor("")).toBe("https://veyso.io/");
  });
});

describe("llms.txt", () => {
  const llms = read("public", "llms.txt");

  it("exists, and is not the marketing page", () => {
    expect(llms.length).toBeGreaterThan(0);
    expect(llms.startsWith("<!doctype")).toBe(false);
    expect(llms.startsWith("# Veyso")).toBe(true);
  });

  it("links every page the sitemap lists", () => {
    // An answer engine following this file should reach the same set of pages a
    // crawler following the sitemap would. Two lists that disagree is one of
    // them being wrong about what the site is.
    for (const policy of POLICIES) expect(llms).toContain(`${SITE_ORIGIN}/${policy.slug}`);
  });
});

describe("per-page head", () => {
  it("gives each policy its own title and description", () => {
    // All four addresses answered with one head until now: same title, same
    // description, which to a search engine is one page served four times.
    const titles = new Set<string>();
    const descriptions = new Set<string>();

    titles.add(headFor("/", null).title);
    descriptions.add(headFor("/", null).description);
    for (const policy of POLICIES) {
      const head = headFor(`/${policy.slug}`, policy);
      titles.add(head.title);
      descriptions.add(head.description);
    }

    expect(titles.size).toBe(POLICIES.length + 1);
    expect(descriptions.size).toBe(POLICIES.length + 1);
  });

  it("keeps the brand in a policy's title", () => {
    // "Privacy Policy" alone says whose policy it is nowhere, and the brand is
    // the half somebody scans a result for.
    const [privacy] = POLICIES;
    expect(headFor(`/${privacy.slug}`, privacy).title).toBe(`${privacy.title} — Veyso`);
  });

  it("canonicalises each page to itself", () => {
    for (const policy of POLICIES) {
      expect(headFor(`/${policy.slug}`, policy).canonical).toBe(`${SITE_ORIGIN}/${policy.slug}`);
    }
  });
});

describe("the FAQ, which is what an answer engine quotes", () => {
  it("no longer says the Chrome recorder does not exist", () => {
    // It shipped at 0.2.1. Answer engines quote FAQ text close to verbatim, so
    // a wrong fact here is a wrong fact repeated to prospective customers.
    const text = QUESTIONS.map(([question, answer]) => `${question} ${answer}`).join(" ");
    expect(text).not.toMatch(/at the moment you cannot/i);
    expect(text).not.toMatch(/recorder is coming/i);
  });

  it("has an answer for every question, long enough to be worth quoting", () => {
    expect(QUESTIONS.length).toBeGreaterThan(0);
    for (const [question, answer] of QUESTIONS) {
      expect(question.endsWith("?"), question).toBe(true);
      expect(answer.length, question).toBeGreaterThan(80);
    }
  });
});

describe("structured data", () => {
  const types = (pathname: string): string[] => graphFor(pathname).map((node) => String(node["@type"]));

  it("describes the product and its FAQ on the homepage", () => {
    expect(types("/")).toEqual(["WebSite", "Organization", "SoftwareApplication", "FAQPage"]);
  });

  it("does not repeat them on a policy page", () => {
    // A policy carrying SoftwareApplication is a page claiming to be about the
    // software, which is how a rich result ends up pointing at the terms.
    for (const policy of POLICIES) {
      expect(types(`/${policy.slug}`), policy.slug).toEqual(["WebSite", "Organization"]);
    }
  });

  it("generates the FAQ from the FAQ, so the two cannot drift", () => {
    const faq = graphFor("/").find((node) => node["@type"] === "FAQPage") as {
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
    };
    expect(faq.mainEntity).toHaveLength(QUESTIONS.length);
    expect(faq.mainEntity.map((entry) => entry.name)).toEqual(QUESTIONS.map(([question]) => question));
  });

  it("states the pricing the pricing section states, and no figure it does not", () => {
    const app = graphFor("/").find((node) => node["@type"] === "SoftwareApplication") as {
      offers: Array<Record<string, unknown>>;
    };
    expect(app.offers).toHaveLength(2);
    expect(app.offers[0].price).toBe("0");
    // Deliberately a minimum, not a price per video: the site is explicit that a
    // two-minute recording and a ten-minute one do not cost the same, so a
    // single figure here would be one we invented for a schema's benefit.
    expect(app.offers[1]).not.toHaveProperty("price");
    expect((app.offers[1].priceSpecification as { minPrice: string }).minPrice).toBe("5");
  });
});
