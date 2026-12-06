import { useEffect, useMemo } from "react";
import { useHeroCopy } from "../hooks/useVariant";
import { CHROME_STORE_URL } from "@veyso/core";
import { REPO_URL } from "../links";

/**
 * Splits a headline into its lead and the sentence that gets the accent block.
 *
 * A rule rather than a hardcoded string: the hero serves nine headlines (two
 * variants plus seven campaign sources), and marking one of them by name would
 * leave the other eight either unmarked or wrong. Headlines that are a single
 * sentence — the campaign ones — have no second half and stay plain, which is
 * the right outcome: a block covering the entire headline is not emphasis.
 */
function splitHeadline(headline: string): { lead: string; mark: string | null } {
  const m = /^(.*?[.!?])\s+(.+)$/.exec(headline);
  return m ? { lead: m[1], mark: m[2] } : { lead: headline, mark: null };
}

/**
 * The claim, on its own.
 *
 * The before/after used to sit in a second column here, at roughly 46% of the
 * page width. It is the single strongest thing on the page — the only proof
 * that is a product of the product — and it was the smallest. It now runs
 * full width directly below, in `DemoCompare`.
 */
export function Hero() {
  const { variant, headline, sub } = useHeroCopy();
  const { lead, mark } = useMemo(() => splitHeadline(headline), [headline]);

  // Surfaced for analytics and for eyeballing which copy a session was served.
  useEffect(() => {
    document.documentElement.dataset.variant = variant;
  }, [variant]);

  return (
    <section className="hero wrap" id="top">
      <div className="hero__lead">
        <p className="hero__for">{"For SaaS founders and product marketers with no video person."}</p>

        <h1 id="headline">
          {lead}
          {mark ? (
            <>
              {" "}
              <span className="hero__mark">{mark}</span>
            </>
          ) : null}
        </h1>

        <p className="hero__sub">{sub}</p>

        <div className="hero__cta">
          <a className="btn btn--primary btn--lg" href={REPO_URL} target="_blank" rel="noreferrer" data-cta="hero">
            {"Get it on GitHub"}
          </a>
          {/* A button, not the text link this file's own principle 4 asks for.
              
              That principle is about secondary actions that go on reading —
              "how it works", "run it yourself" — which should not compete with the
              one thing the page is asking for. This is not one of those. It is
              the second way in, it leaves for a different site, and as bare
              text beside a filled pill it read as a caption rather than as
              something to press.

              Ghost rather than filled, so it is plainly the second of the two.
              It goes to the listing rather than to "how it works", because
              somebody reading this is deciding whether to install. */}
          <a
            className="btn btn--ghost btn--lg"
            href={CHROME_STORE_URL}
            target="_blank"
            rel="noreferrer"
            data-cta="hero-extension"
          >
            {"Record in Chrome"}
          </a>
        </div>

        <p className="hero__risk">{"Free and open source under the MIT licence. It runs on your own machine."}</p>
      </div>
    </section>
  );
}
