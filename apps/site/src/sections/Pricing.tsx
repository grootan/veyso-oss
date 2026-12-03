import { useState } from "react";
import { startUrl } from "../appUrl";
import { SelfHostInterest } from "./SelfHostInterest";

/**
 * Two product lines.
 *
 * Cloud is credit, not subscription. Nothing renews, nothing lapses, and
 * nobody is billed in a month they did not export anything — which is the
 * shape this actually has: somebody makes four demos in a launch week and none
 * for a quarter. A monthly figure would describe a product nobody is using.
 *
 * The credit is spent on what a video costs to make, so the rows say "from"
 * rather than a price per video: a two-minute recording and a ten-minute one do
 * not cost the same to transcribe, analyse and cut, and a flat number would
 * either overcharge the first or lose money on the second.
 *
 * No currency conversion. Geo pricing is deliberately deferred: a visitor in
 * London shown £4 while checkout charges $5 is worse than showing USD.
 */
const CLOUD_ROWS: Array<[string, string, boolean]> = [
  ["Your first 3 videos — up to 5 min each", "On us", true],
  ["Then top up credit, from", "$5", false],
];

const CLOUD_INCLUDES = [
  "Credit is spent per export, and nothing expires",
  // Its own line now. It was the tail of "re-cuts and voice swaps are free",
  // which is where the cheapest thing on this list went to be overlooked:
  // nothing is spent on a render that happens on your own machine, so nothing
  // counts them either.
  "Unlimited free renders in your own browser",
  // Not "you may leave the voice off" — the opposite. A recording with no
  // speech on it is read from the screen instead, and comes back narrated.
  "Silent recordings too — the narration is written from the screen",
  "No watermark, ever",
  "The cost is shown before anything is processed",
  "Script edits and voice swaps on a demo are free",
  // Languages and later launch film versions are not free, so the line above
  // no longer covers everything; this says where the price shows instead.
  "Languages and new launch film versions are priced before you confirm",
  "A failed render costs you nothing",
];

/**
 * One tier, free, with a resolution ceiling.
 *
 * No price table at all — the card had two rows and a $10 subscription, which
 * is three numbers to weigh on a plan that cannot be bought yet. What somebody
 * needs to know is that running it themselves costs nothing and what the free
 * ceiling is; 720p is a real limit rather than a nag, and no watermark means
 * what comes out is theirs to use.
 *
 * It also gives Cloud a reason to exist that is not "we removed something".
 * That reason used to be 4K, which Cloud no longer offers either — it is
 * "coming soon" on the export screen until parallel rendering makes it an
 * ordinary render rather than most of a working day. What Cloud actually sells
 * is 1080p and the providers: somebody self-hosting supplies their own keys
 * and pays each of them directly.
 */
const SELF_INCLUDES = [
  "Run it on a laptop or your own server",
  "Bring your own API keys",
  "Unlimited exports, however many you need",
  "Exports up to 720p, no watermark",
];

type Plan = "cloud" | "self";

/**
 * The words either side of the cards, which belong to a plan like the cards do.
 *
 * Both of these used to be written once for the section, from back when both
 * cards were on screen together and a reader could see which half each sentence
 * was about. Behind a switch they cannot: "top up credit from $5" and "credit
 * never expires" sat over the self-hosted card, which has no credit and no
 * price, and read as though it did.
 *
 * The recording limit is the one fact that is true of both, so it is the one
 * thing the self-hosted footnote keeps.
 */
const COPY: Record<Plan, { lede: string; note: string }> = {
  cloud: {
    lede: "First 3 videos on us — up to 5 minutes of footage each. After that you top up credit from $5 and each export draws from it. Nothing renews.",
    note: "Built for demo recordings up to 10 minutes. Upload one you already have, or record it with the Veyso extension for Chrome — or make a launch film from your website, with no recording at all. Credit never expires. Prices in USD.",
  },
  self: {
    lede: "Run the whole pipeline on your own machine, with your own provider keys. There is nothing to buy from us — the only cost is what those providers charge you.",
    note: "Built for demo recordings up to 10 minutes. Upload one you already have, or record it with the Veyso extension for Chrome.",
  },
};

function Row({ k, v, free }: { k: string; v: string; free?: boolean }) {
  return (
    <div className={`pay__row${free ? " pay__row--free" : ""}`}>
      <span className="pay__k">{k}</span>
      <span className="pay__v">{v}</span>
    </div>
  );
}

export function Pricing() {
  /**
   * One plan at a time, chosen rather than compared.
   *
   * Two cards side by side asked somebody to diff them, and they are not
   * comparable in the way that implies: one is a service you pay per export,
   * the other is software you run and cannot buy yet. A toggle says "these are
   * two different things" where a grid says "these are two sizes of the same
   * thing".
   *
   * It also settles the height: one card is visible, so there is no shorter
   * card sitting beside a taller one, and the call to action can sit at the
   * bottom of both without either being padded to match.
   */
  const [plan, setPlan] = useState<Plan>("cloud");

  return (
    <section className="section wrap rule-top" id="pricing">
      <h2>{"Pricing"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {COPY[plan].lede}
      </p>

      {/* Radios rather than buttons: this is one choice with two options, which
          is what a radio group is, and it arrives with arrow-key navigation and
          the right thing said by a screen reader for free. */}
      <div className="switch" role="radiogroup" aria-label="Which plan" style={{ marginTop: "var(--space-xl)" }}>
        <label className="switch__opt">
          <input type="radio" name="plan" value="cloud" checked={plan === "cloud"} onChange={() => setPlan("cloud")} />
          <span>Cloud</span>
        </label>
        <label className="switch__opt">
          <input type="radio" name="plan" value="self" checked={plan === "self"} onChange={() => setPlan("self")} />
          <span>Self-hosted</span>
        </label>
      </div>

      <div className="plans" style={{ marginTop: "var(--space-lg)" }}>
        <article className="plan plan--best" hidden={plan !== "cloud"}>
          <p className="plan__name">{"Cloud"}</p>
          <p className="plan__note">{"No subscription. Add credit when you need it, and each export draws from it."}</p>

          <div className="pay">
            {CLOUD_ROWS.map(([k, v, free]) => (
              <Row key={k} k={k} v={v} free={free} />
            ))}
          </div>

          <ul className="plan__list">
            {CLOUD_INCLUDES.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <a className="btn btn--primary" href={startUrl()} data-cta="plan-cloud">
            {"Make my first demo"}
          </a>
        </article>

        <article className="plan" hidden={plan !== "self"}>
          <p className="plan__name">{"Self-hosted"}</p>
          <p className="plan__note">
            <span className="soon">Coming soon</span>
            {"Your keys, your machine. The footage never leaves it. Register interest and we will be in touch."}
          </p>

          <ul className="plan__list">
            {SELF_INCLUDES.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <SelfHostInterest />
        </article>
      </div>

      <p
        style={{
          marginTop: "var(--space-lg)",
          fontSize: "var(--text-sm)",
          color: "var(--color-ink-4)",
          maxWidth: "var(--measure)",
        }}
      >
        {COPY[plan].note}
      </p>
    </section>
  );
}
