import { useMemo } from "react";

export type Variant = "cold" | "warm";

export interface HeroCopy {
  variant: Variant;
  headline: string;
  sub: string;
}

/**
 * Cold traffic has never heard of the product; warm traffic has already read
 * something of yours. `?v=cold` / `?v=warm` forces one, otherwise it is read
 * from `utm_medium`.
 */
const VARIANTS: Record<Variant, { headline: string; sub: string }> = {
  cold: {
    headline: "Rough recording in. Finished demo out.",
    sub: "Veyso cuts the dead air from your screen recording, writes the script, and narrates it. No editor, no second take, no video person.",
  },
  warm: {
    headline: "Product videos. Made in minutes.",
    sub: "Upload the take you already have. Get back a narrated demo you can ship today.",
  },
};

/** A campaign source can override the headline alone; the subhead stays. */
const BY_SOURCE: Record<string, string> = {
  reddit: "You already recorded it. Skip the edit.",
  producthunt: "Ship the launch demo tonight",
  linkedin: "Demo videos without a video person",
  twitter: "Rough recording in. Finished demo out.",
  x: "Rough recording in. Finished demo out.",
  google: "Turn screen recordings into demo videos",
  youtube: "Stop editing your product demos",
};

/**
 * The hero's copy for this visitor.
 *
 * In the single-file build this rewrote `textContent` after render, which meant
 * the markup and the variant table both held a copy of the same sentence — and
 * they drifted. Here the copy has one home.
 *
 * Campaign headlines apply to English only: swapping an English headline onto a
 * translated page would leave the hero speaking two languages at once.
 */
export function useHeroCopy(): HeroCopy {
  return useMemo(() => {
    const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    const forced = (params.get("v") || "").toLowerCase();
    const medium = (params.get("utm_medium") || "").toLowerCase();
    const source = (params.get("utm_source") || "").toLowerCase();

    const variant: Variant =
      forced === "cold" || forced === "warm"
        ? (forced as Variant)
        : /cpc|ppc|paid|display|social_paid/.test(medium)
          ? "cold"
          : "warm";

    const base = VARIANTS[variant];
    // The `lang === "en"` guard that used to be here is gone with the language
    // switcher: there is one language, so a headline written for a referrer is
    // always the right one to use.
    const headline = BY_SOURCE[source] ?? base.headline;
    return { variant, headline, sub: base.sub };
  }, []);
}
