import { afterEach, describe, expect, it, vi } from "vitest";
import { bannerWanted } from "../apps/site/src/legal/CookieBanner.js";
import {
  COMPANY,
  LAST_UPDATED,
  POLICIES,
  PRIVACY,
  SITE_VERSION,
  SUPPORT_EMAIL,
  isHomePath,
  normalizePath,
  policyForPath,
} from "../apps/site/src/legal/content.js";
import { analyticsAllowed, consent, onConsentChange, setConsent } from "@veyso/core";

/**
 * The one policy, and the consent that gates analytics.
 *
 * Two different things are worth pinning here. The routing, because it is the
 * whole of the site's routing and a typo in it serves the marketing page to
 * somebody who asked for the privacy policy — which looks like the policy does
 * not exist. And the consent store, because the rule it enforces is one that
 * fails silently: analytics loaded before the question is answered looks
 * identical to analytics loaded after it.
 */
describe("finding a policy from the path", () => {
  it("has one policy, privacy, for the website alone", () => {
    expect(POLICIES.map((p) => p.slug)).toEqual(["privacy"]);
    expect(policyForPath("/privacy")?.slug).toBe("privacy");
    expect(policyForPath("/privacy.html")?.slug).toBe("privacy");
    expect(normalizePath("/privacy.html")).toBe("/privacy");
    expect(isHomePath("/index.html")).toBe(true);
    expect(isHomePath("/")).toBe(true);
    expect(isHomePath("/nope")).toBe(false);
    expect(policyForPath("/terms")).toBeNull();
    expect(policyForPath("/cookies")).toBeNull();
  });

  it("does not care about a trailing slash", () => {
    // nginx serves index.html for both, and a link or a search result that
    // carries one should not be the difference between a document and the
    // marketing page.
    expect(policyForPath("/privacy/")?.slug).toBe("privacy");
    expect(policyForPath("privacy")?.slug).toBe("privacy");
  });

  it("leaves everything else to the marketing page", () => {
    expect(policyForPath("/")).toBeNull();
    expect(policyForPath("/pricing")).toBeNull();
    expect(policyForPath("/privacy-policy")).toBeNull();
  });
});

describe("what the policies say", () => {
  it("gives every one of them a way to reach a person", () => {
    for (const policy of POLICIES) {
      const text = JSON.stringify(policy);
      expect(text, `${policy.slug} has no support address`).toContain(SUPPORT_EMAIL);
    }
  });

  it("names the company that is actually liable", () => {
    expect(COMPANY).toBe("EZTO TECHNOLOGIES Pte. Ltd.");
    expect(JSON.stringify(POLICIES)).toContain(COMPANY);
  });

  it("uses the .io address everywhere, not the .com one", () => {
    // The footer said support@veyso.com until these pages were written. A
    // policy that publishes an address nobody reads is worse than no policy.
    expect(SUPPORT_EMAIL).toBe("support@veyso.io");
    expect(JSON.stringify(POLICIES)).not.toContain("support@veyso.com");
  });

  /**
   * The placeholders are deliberate — a registered address invented for a legal
   * document is worse than an obvious gap — but they must not be forgotten.
   * This lists them, so adding a new one is a decision somebody makes rather
   * than something that slips in, and removing them all breaks this test in the
   * one way that is worth breaking.
   */
  it("has exactly the gaps we know about", () => {
    const gaps = POLICIES.flatMap((policy) =>
      policy.clauses.flatMap((clause) =>
        clause.body.filter((line) => line.includes("TO CONFIRM")).map((line) => `${policy.slug}: ${line.slice(-60)}`),
      ),
    );

    // Registered office, and the supervisory authority.
    expect(gaps).toHaveLength(2);
    expect(gaps.filter((g) => g.includes("Registered office"))).toHaveLength(1);
    expect(gaps.some((g) => g.includes("Supervisory authority"))).toBe(true);
  });

  it("carries a date and a version that the footer can show", () => {
    expect(LAST_UPDATED).toMatch(/^\d{1,2} \w+ \d{4}$/);
    expect(SITE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("gives every clause something under its heading", () => {
    for (const policy of POLICIES) {
      for (const clause of policy.clauses) {
        const filled = clause.body.length > 0 || Boolean(clause.list) || Boolean(clause.table);
        expect(filled, `${policy.slug} / ${clause.heading} is an empty heading`).toBe(true);
      }
    }
  });
});

describe("the privacy page", () => {
  it("says the self-hosted software sends nothing to the Veyso team", () => {
    const text = JSON.stringify(PRIVACY);
    expect(text).toMatch(/GitHub Pages/);
    expect(text).toMatch(/sends nothing to the Veyso team/);
    expect(text).not.toMatch(/PropelAuth|Stripe|Fly\.io|Tigris|credit|account/i);
  });
});

describe("the cookie banner", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const held = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it("shows no banner when no analytics key is configured", () => {
    for (const cfg of [undefined, { posthogKey: "" }, { posthogKey: "${VEYSO_POSTHOG_KEY}", posthogHost: "x" }]) {
      vi.stubGlobal("window", { localStorage: held(), VEYSO_SITE_CONFIG: cfg });
      expect(bannerWanted()).toBe(false);
    }
  });

  it("asks only when a key is configured and nobody has answered", () => {
    const config = { posthogKey: "phc_x", posthogHost: "https://eu.i.posthog.com" };
    vi.stubGlobal("window", { localStorage: held(), VEYSO_SITE_CONFIG: config });
    expect(bannerWanted()).toBe(true);
    setConsent("declined");
    expect(bannerWanted()).toBe(false);
  });
});

describe("consent, which gates analytics", () => {
  const store = () => {
    const held = new Map<string, string>();
    return {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
    };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("grants nothing until the question is answered", () => {
    vi.stubGlobal("window", { localStorage: store() });

    expect(consent()).toBeNull();
    // The rule the whole banner exists to enforce.
    expect(analyticsAllowed()).toBe(false);
  });

  it("remembers a yes, and a no", () => {
    vi.stubGlobal("window", { localStorage: store() });

    setConsent("accepted");
    expect(analyticsAllowed()).toBe(true);

    setConsent("declined");
    expect(consent()).toBe("declined");
    expect(analyticsAllowed()).toBe(false);
  });

  it("tells analytics the moment the answer changes, without a reload", () => {
    vi.stubGlobal("window", { localStorage: store() });
    const heard: Array<string | null> = [];
    const stop = onConsentChange((value) => heard.push(value));

    setConsent("accepted");
    expect(heard).toEqual(["accepted"]);

    stop();
    setConsent("declined");
    expect(heard).toEqual(["accepted"]);
  });

  it("treats a browser that refuses storage as not having been asked", () => {
    // Blocking site data makes localStorage throw outright rather than return
    // nothing. Granting analytics on that path would be the exact failure the
    // banner exists to prevent, so the read has to fail closed.
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("The operation is insecure.");
        },
        setItem: () => {
          throw new Error("The operation is insecure.");
        },
      },
    });

    expect(consent()).toBeNull();
    expect(analyticsAllowed()).toBe(false);
    // And the button still has to work rather than take the page down.
    expect(() => setConsent("accepted")).not.toThrow();
  });
});

/**
 * That the gate is actually wired, not merely available.
 *
 * `analyticsAllowed()` existing is not the same as analytics asking it, and the
 * difference is invisible: a page with PostHog running before consent looks
 * exactly like one without. So this reads the two modules that load it and
 * checks the shape of what they do, which is the only thing a node test can see
 * without a DOM — and it is the thing that would break if somebody wired a
 * capture call straight to the library again.
 */
describe("analytics is behind the gate", () => {
  const modules = ["apps/web/src/lib/posthog.ts", "apps/site/src/lib/posthog.ts"];

  /**
   * Comments removed before anything is matched.
   *
   * Both of these modules explain in prose what the wizard did wrong, and that
   * explanation naturally contains the thing being forbidden. Matching the file
   * whole would fail on the documentation of the fix, which is the one place
   * the string ought to appear.
   */
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  it("never calls init at import time", async () => {
    const { readFile } = await import("node:fs/promises");
    for (const file of modules) {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      // init lives inside start(), and start() is called only from the consent
      // check and the change handler.
      const topLevelInit = /^posthog\.init\(/m.test(code(source));
      expect(topLevelInit, `${file} calls posthog.init at import`).toBe(false);
      expect(source, `${file} does not consult consent`).toContain("analyticsAllowed()");
      expect(source, `${file} does not react to a change of mind`).toContain("onConsentChange");
    }
  });

  it("does not let the wizard's build-time key back in", async () => {
    const { readFile } = await import("node:fs/promises");
    for (const file of modules) {
      const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
      // import.meta.env compiles the key into the bundle, which ties one static
      // image to one PostHog project and means a rebuild to move it.
      expect(code(source), `${file} reads the key at build time`).not.toContain("import.meta.env");
    }
  });

  it("keeps every call site off the library directly", async () => {
    const { readFile, readdir } = await import("node:fs/promises");
    const roots = ["apps/web/src", "apps/site/src"];
    const offenders: string[] = [];

    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) await walk(path);
        else if (/\.tsx?$/.test(entry.name) && !path.endsWith("lib/posthog.ts")) {
          const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
          if (/from ["']posthog-js["']/.test(code(source))) offenders.push(path);
        }
      }
    };
    for (const root of roots) await walk(root);

    // Importing the client directly sidesteps the gate, and `capture` on an
    // uninitialised client queues the event and sends it the moment init runs —
    // so the whole pre-consent visit would arrive the instant somebody accepted.
    expect(offenders).toEqual([]);
  });
});
