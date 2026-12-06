import { useEffect, useState } from "react";
import { consent, setConsent } from "@veyso/core";
import { analyticsConfig } from "../siteConfig";

/**
 * Whether there is anything to ask.
 *
 * With no analytics key configured nothing would ever load, so there is nothing
 * to consent to and a banner would be asking for permission to do nothing. The
 * key is judged the way analytics itself judges it, by `analyticsConfig()`.
 */
export function bannerWanted(): boolean {
  return analyticsConfig() !== null && consent() === null;
}

/**
 * The cookie prompt.
 *
 * Two buttons of equal weight. A prompt where "Accept" is a filled button and
 * "Decline" is grey six-point text is a prompt that has decided for you, and it
 * is the pattern regulators have been steadily ruling is not consent at all.
 *
 * It does not block the page. Nothing behind it is gated — analytics simply
 * does not load until the question is answered — so a modal over the content
 * would be demanding an answer to buy something we have not yet given.
 *
 * Rendered only when a key is configured and the question is unanswered. The choice is remembered
 * in this browser; clearing site data asks again.
 */
export function CookieBanner() {
  // Read after mount rather than during render: localStorage is per-browser
  // state, and touching it while rendering makes the first paint depend on
  // something the server could never know.
  const [asked, setAsked] = useState(true);

  useEffect(() => {
    setAsked(!bannerWanted());
  }, []);

  if (asked) return null;

  const answer = (value: "accepted" | "declined") => {
    setConsent(value);
    setAsked(true);
  };

  return (
    <aside className="cookie" role="region" aria-label="Cookies">
      <div className="cookie__inner">
        <p className="cookie__say">
          {
            "We would like to count how this site is used, so we can see which parts help and which do not. Nothing is loaded until you say. "
          }
          <a href="/privacy">{"What this means"}</a>
        </p>
        <div className="cookie__acts">
          <button type="button" className="btn btn--ghost" onClick={() => answer("declined")}>
            {"No thanks"}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => answer("accepted")}>
            {"That is fine"}
          </button>
        </div>
      </div>
    </aside>
  );
}
