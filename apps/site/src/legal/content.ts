/**
 * The privacy policy, as data. It covers this website alone.
 *
 * Every factual claim here is taken from what the site does rather than from a
 * template: the analytics are `src/lib/posthog.ts` behind the consent gate in
 * `@veyso/core`, and the hosting is GitHub Pages. The software is MIT-licensed
 * and self-hosted, so it has no policy of its own to write: it sends nothing to
 * the Veyso team. A policy that describes a different product is worse than
 * none, because it is the version somebody will hold us to.
 *
 * It has not been reviewed by a lawyer. Anything that depends on the company's
 * own particulars — registered address, company number, the supervisory
 * authority — is marked TO CONFIRM rather than guessed at, and those must be
 * filled in before this is relied on.
 */

export const COMPANY = "EZTO TECHNOLOGIES Pte. Ltd.";
export const SUPPORT_EMAIL = "support@veyso.io";

/**
 * Shown in the footer beside the copyright. Not read from package.json: that
 * number is the workspace's own and moves with every release of anything,
 * whereas this is the version of the product a visitor is looking at.
 */
export const SITE_VERSION = "2.0.0";

/** The date the wording below last changed. Update it when the wording does. */
export const LAST_UPDATED = "4 December 2026";

export interface Clause {
  heading: string;
  /** Paragraphs. */
  body: string[];
  /** An optional list under the paragraphs. */
  list?: string[];
  /** An optional table: a header pair, then rows. */
  table?: { head: [string, string]; rows: Array<[string, string]> };
}

export interface Policy {
  slug: string;
  title: string;
  /** One sentence, shown under the title and used as the meta description. */
  summary: string;
  clauses: Clause[];
}

const CONTACT: Clause = {
  heading: "Getting in touch",
  body: [
    `Questions about any of this, and requests to see or delete anything we hold about you, go to ${SUPPORT_EMAIL}. A person reads it.`,
    `${COMPANY} is the controller of the personal data described here. Registered office and company number: TO CONFIRM.`,
  ],
};

export const PRIVACY: Policy = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: "What this website collects, who hosts it, and what the self-hosted software sends us: nothing.",
  clauses: [
    {
      heading: "The short version",
      body: [
        "This policy covers the website at veyso.io and the Veyso recorder for Chrome (both described below). It does not cover the software you run yourself. The website collects nothing about you unless you say yes to analytics. If you do, we count page views, clicks and errors, with basic browser and device details and an approximate location.",
        "The software itself is open source and runs on your own machine. It sends nothing to the Veyso team.",
        "We do not sell anything to anybody, we do not run advertising, and we do not build profiles of visitors.",
      ],
    },
    {
      heading: "Who hosts this site",
      body: [
        "veyso.io is served by GitHub Pages. GitHub logs the IP address of every visitor to a Pages site, as GitHub's own privacy statement describes, and we do not control or see those logs. How GitHub handles them is set out in GitHub's privacy statement.",
        "We keep no server of our own for this site. There is no login, no form that stores what you type, and no database behind it.",
      ],
    },
    {
      heading: "Analytics, and the one thing stored in your browser",
      body: [
        "When the site has an analytics key configured, a banner asks whether we may count visits. Without one, there is no banner, nothing to consent to, and nothing is sent.",
        "If you say yes, we use PostHog to record page views, clicks and errors, with basic browser and device details (browser, device type, referrer) and an approximate location worked out from your IP address, so we can see which parts of the page help and which do not. Nothing is sent to PostHog, and it is not started, before you accept. Declining changes nothing about the page.",
        "Your answer is the only thing this site stores itself, and it is kept in this browser's local storage. Clearing site data asks again. PostHog sets its own identifier in the browser once you accept.",
      ],
      table: {
        head: ["What", "Why it exists"],
        rows: [
          [
            "Your yes or no, in this browser's local storage",
            "So the banner does not ask on every visit. Never sent anywhere.",
          ],
          [
            "PostHog's identifier, and the page views, clicks, errors and browser details it records, only if you accept",
            "To see how the site is used. Nothing is sent, and PostHog is not started, until you accept.",
          ],
        ],
      },
    },
    {
      heading: "No advertising, no tracking across sites",
      body: [
        "There is no advertising on this site, no advertising cookies, and no cross-site tracking. Nothing here is shared with an ad network, because we do not use one.",
      ],
    },
    {
      heading: "The Veyso recorder for Chrome",
      body: [
        "The recorder sends a recording only to the Veyso server address you save in its popup, and only when you press Stop. It reads which element you clicked, typed into or scrolled and a short label for it, taken from visible captions and attributes, and never what you type into a field. It records only the tab you choose, and does nothing until you start.",
        "It stores the server address and your microphone choice in your browser, plus the state of a recording in progress until the browser closes, and nothing else. It has no analytics, no telemetry and no advertising, and it sends nothing to the Veyso team. What happens to a recording after it reaches your server is decided by that install.",
      ],
    },
    {
      heading: "If you run the software yourself",
      body: [
        "Self-hosted Veyso sends nothing to the Veyso team. It talks only to the AI providers you configure, with your own keys, and this policy does not apply to what you send them: their terms do. The footage stays on your machine.",
      ],
    },
    {
      heading: "Your rights",
      body: [
        `You can ask for a copy of what we hold about you, ask us to correct it, or ask us to delete it. Write to ${SUPPORT_EMAIL} and we will answer within 30 days.`,
        "Where you are in a jurisdiction that grants a right to complain to a supervisory authority, you can do that instead of, or as well as, writing to us. Supervisory authority: TO CONFIRM.",
      ],
    },
    CONTACT,
  ],
};

export const POLICIES: Policy[] = [PRIVACY];

/**
 * The address without the file Pages may serve it from: `/privacy.html` and
 * `/index.html` are the same documents as `/privacy` and `/`.
 */
export function normalizePath(pathname: string): string {
  const path = pathname.replace(/\/index\.html$/, "/").replace(/\.html$/, "");
  return path === "" ? "/" : path;
}

/** Whether this path is the home page. */
export function isHomePath(pathname: string): boolean {
  return normalizePath(pathname).replace(/\/+$/, "") === "";
}

/**
 * The policy for a path, or null when the path is not one of ours.
 *
 * Here rather than beside the component that renders it: this is the whole of
 * the site's routing, it is a pure function of a string, and keeping it out of
 * a .tsx is what lets it be tested without a DOM.
 *
 * Slashes are stripped from both ends so that /privacy, /privacy/ and the bare
 * privacy all answer the same — nginx will serve index.html for all three, and
 * a trailing slash arriving from a link or a search result should not be the
 * difference between a document and the marketing page.
 */
export function policyForPath(pathname: string): Policy | null {
  const slug = normalizePath(pathname).replace(/^\/+|\/+$/g, "");
  return POLICIES.find((policy) => policy.slug === slug) ?? null;
}
