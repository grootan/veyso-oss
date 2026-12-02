import { COMPANY, SUPPORT_EMAIL } from "../legal/content";
import { QUESTIONS } from "../sections/Faq";
import { SITE_ORIGIN, canonicalFor } from "../siteOrigin";
import { HOME_DESCRIPTION } from "./head";

/**
 * What Veyso is, in the form a machine reads.
 *
 * The cheapest thing on this list and the one that survives everything else
 * going wrong: JSON-LD is machine-readable by definition, so it does not depend
 * on a crawler rendering the page, parsing prose, or guessing which paragraph
 * is the pricing. An answer engine asked "what does Veyso cost" can be right
 * from this alone.
 *
 * Every value is generated from what the page already says — `QUESTIONS` is the
 * FAQ component's own array, the company and support address come from the
 * policies. Nothing here is a second copy to keep in step, because the version
 * of this that gets written by hand is the version that still describes last
 * quarter's pricing two years later.
 *
 * Rendered as part of the tree rather than injected, so the prerenderer picks
 * it up with everything else and it arrives in the raw HTML.
 */

/** Stringified once per page. The `<` escape is what stops a `</script>` in any value closing the block early. */
function ld(data: unknown): { __html: string } {
  return { __html: JSON.stringify(data, null, 2).replace(/</g, "\\u003c") };
}

const ORGANIZATION = {
  "@type": "Organization",
  "@id": `${SITE_ORIGIN}/#organization`,
  name: "Veyso",
  legalName: COMPANY,
  url: `${SITE_ORIGIN}/`,
  logo: `${SITE_ORIGIN}/brand/icon-512.png`,
  email: SUPPORT_EMAIL,
};

/**
 * The product.
 *
 * `offers` says the two things the pricing page says and nothing it does not: a
 * free tier exists, and credit starts at $5. Deliberately not a price *per
 * video* — the site is explicit that a two-minute recording and a ten-minute
 * one do not cost the same, so a single figure here would be a number we had
 * invented for the benefit of a schema.
 */
const APPLICATION = {
  "@type": "SoftwareApplication",
  "@id": `${SITE_ORIGIN}/#software`,
  name: "Veyso",
  applicationCategory: "MultimediaApplication",
  applicationSubCategory: "Video editing",
  operatingSystem: "Web browser",
  url: `${SITE_ORIGIN}/`,
  description: HOME_DESCRIPTION,
  publisher: { "@id": `${SITE_ORIGIN}/#organization` },
  /** The same list the page makes, in the order it makes it. */
  featureList: [
    "Automatic cuts, zoom to clicks, word-timed captions and AI narration for screen recordings",
    "Launch films made from a website or a description, in ten styles",
    "Eleven languages besides English, with the product's name kept as written",
    "Published pages and iframe embeds with a language switch and view stats",
  ],
  offers: [
    {
      "@type": "Offer",
      name: "First three videos",
      price: "0",
      priceCurrency: "USD",
      description: "The first three videos are free, up to five minutes of footage each.",
    },
    {
      "@type": "Offer",
      name: "Credit",
      priceCurrency: "USD",
      description:
        "After the free three, top up credit from $5. Each export draws from the balance. " +
        "Nothing renews and credit does not expire.",
      priceSpecification: {
        "@type": "PriceSpecification",
        minPrice: "5",
        priceCurrency: "USD",
      },
    },
  ],
};

const FAQ = {
  "@type": "FAQPage",
  "@id": `${SITE_ORIGIN}/#faq`,
  mainEntity: QUESTIONS.map(([question, answer]) => ({
    "@type": "Question",
    name: question,
    acceptedAnswer: { "@type": "Answer", text: answer },
  })),
};

/**
 * One graph rather than three blocks.
 *
 * `@graph` lets the software reference the organisation by `@id` instead of
 * repeating it, which is what makes "who publishes this" a link a parser can
 * follow rather than two names it has to decide are the same company.
 */
/**
 * The graph for a path, separately from rendering it.
 *
 * Exported so the shape can be asserted without a DOM: the FAQ count matching
 * `QUESTIONS`, and the software description appearing on the homepage and
 * nowhere else, are both things that would otherwise only be checkable by
 * building the site and reading the output.
 */
export function graphFor(pathname: string): Array<Record<string, unknown>> {
  return [
    {
      "@type": "WebSite",
      "@id": `${SITE_ORIGIN}/#website`,
      url: `${SITE_ORIGIN}/`,
      name: "Veyso",
      publisher: { "@id": `${SITE_ORIGIN}/#organization` },
      inLanguage: "en",
    },
    ORGANIZATION,
    // Only on the homepage. The product and its FAQ are described there; a
    // policy page repeating both would be claiming each is a page about the
    // software, which is how a rich result ends up pointing at the terms.
    ...(canonicalFor(pathname) === canonicalFor("/") ? [APPLICATION, FAQ] : []),
  ];
}

export function StructuredData({ pathname }: { pathname: string }) {
  return (
    <script
      type="application/ld+json"
      // The content is generated from typed values, not from anything a visitor
      // supplies, and JSON.stringify is what produces it.
      dangerouslySetInnerHTML={ld({ "@context": "https://schema.org", "@graph": graphFor(pathname) })}
    />
  );
}
