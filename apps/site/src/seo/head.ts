import type { Policy } from "../legal/content";
import { canonicalFor } from "../siteOrigin";

/**
 * The title, the description and the canonical, per page.
 *
 * Both addresses used to answer with one head: `/` and `/privacy`
 * both titled "Veyso — Product videos. Made in
 * minutes." with the same description. To a search engine that is one page
 * served twice, and the one it cannot tell apart is the one nothing links to
 * prominently.
 *
 * Written into the DOM rather than held in state, because there is no state to
 * hold: these are real navigations, so the document is replaced whenever the
 * answer changes. It runs during render rather than in an effect for the same
 * reason the prerenderer exists — an effect fires after paint, and the snapshot
 * is taken from the DOM.
 */

/** The homepage's, which is also the fallback in `index.html`. */
export const HOME_TITLE = "Veyso — Product videos. Made in minutes.";
export const HOME_DESCRIPTION =
  "Open-source, self-hosted. Give it a rough screen recording and it cuts it, writes the script and narrates it. " +
  "No recording? Start from your website. Runs on your machine, on your own keys.";

export interface PageHead {
  title: string;
  description: string;
  canonical: string;
  /** Keep this page out of search indexes. Set for the not-found page. */
  noindex?: boolean;
}

/**
 * What this path should say it is.
 *
 * A policy's own `title` and `summary` rather than anything written twice —
 * they are already the heading and the standfirst on the page itself, so a
 * search result that quotes them is quoting what the visitor will read.
 */
export function headFor(pathname: string, policy: Policy | null, notFound = false): PageHead {
  if (notFound) {
    return {
      title: "Page not found — Veyso",
      description:
        "There is no page at this address. Veyso is open source; the home page and the repository are one click away.",
      canonical: canonicalFor(pathname),
      noindex: true,
    };
  }
  if (!policy) {
    return { title: HOME_TITLE, description: HOME_DESCRIPTION, canonical: canonicalFor(pathname) };
  }
  return {
    // Suffixed, not replaced. A result reading "Privacy Policy" alone says
    // whose policy it is nowhere, and the brand is the half somebody scans for.
    title: `${policy.title} — Veyso`,
    description: policy.summary,
    canonical: canonicalFor(pathname),
  };
}

/**
 * Puts it in the document.
 *
 * Every tag is updated in place if it exists and created if it does not, so
 * this works identically against the static `index.html` and against a page the
 * prerenderer has already been through — which matters, because the second pass
 * is what a returning visitor's browser does on top of the first.
 *
 * `og:url` moves with the canonical. It is the address a share card claims to
 * be, and a policy page sharing as the homepage is the same wrong answer in a
 * different place.
 */
export function applyHead(head: PageHead): void {
  if (typeof document === "undefined") return;

  document.title = head.title;

  const set = (selector: string, create: () => Element, attribute: string, value: string): void => {
    let tag = document.head.querySelector(selector);
    if (!tag) {
      tag = create();
      document.head.append(tag);
    }
    if (tag.getAttribute(attribute) !== value) tag.setAttribute(attribute, value);
  };

  const meta = (key: "name" | "property", name: string, value: string): void =>
    set(
      `meta[${key}="${name}"]`,
      () => {
        const tag = document.createElement("meta");
        tag.setAttribute(key, name);
        return tag;
      },
      "content",
      value,
    );

  set(
    'link[rel="canonical"]',
    () => {
      const tag = document.createElement("link");
      tag.setAttribute("rel", "canonical");
      return tag;
    },
    "href",
    head.canonical,
  );

  meta("name", "description", head.description);
  if (head.noindex) meta("name", "robots", "noindex");
  meta("property", "og:url", head.canonical);
  meta("property", "og:title", head.title);
  meta("property", "og:description", head.description);
  meta("name", "twitter:title", head.title);
  meta("name", "twitter:description", head.description);
}
