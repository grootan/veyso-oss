import type { CSSProperties } from "react";
import { FeatureArt } from "./FeatureViz";

const LAUNCH_WORDS = ["Invoices,", "paid", "on", "time."];

/**
 * An address goes in, a film comes out.
 *
 * The address is drawn first and stays, because the claim is what the film is
 * made from. The film's words land one at a time — the way a launch film's
 * kinetic type does — on a dark frame with the brand's own mark in the corner.
 */
export function LaunchViz() {
  return (
    <div className="show__art">
      <FeatureArt>
        <div className="ln">
          <span className="ln__url">acme.com</span>
          <span className="ln__arrow" />
          <div className="ln__film">
            <i className="ln__logo" />
            <span className="ln__words">
              {LAUNCH_WORDS.map((word, i) => (
                <i key={word} style={{ "--d": `${0.9 + i * 0.22}s` } as CSSProperties}>
                  {word}
                </i>
              ))}
            </span>
            <i className="ln__bar" />
            <span className="ln__time">0:52</span>
          </div>
        </div>
      </FeatureArt>
    </div>
  );
}

/**
 * The same line in three languages, with the name left alone.
 *
 * Shown in the caption bar of one picture rather than as three cards, because
 * the claim is that it is the same video. "Acme" is marked in every line: it is
 * the one word that does not change, which is the keep-terms promise.
 */
const LANG_LINES: Array<[string, string, string]> = [
  ["EN", "Acme", " finds the invoice for you."],
  ["DE", "Acme", " findet die Rechnung für Sie."],
  ["JA", "Acme", " が請求書を見つけます。"],
];

export function LanguagesViz() {
  return (
    <div className="show__art">
      <FeatureArt>
        <div className="lg">
          <span className="lg__pic" />
          <span className="lg__tabs">
            {LANG_LINES.map(([code], i) => (
              <i key={code} className={`lg__tab lg__tab--${i}`}>
                {code}
              </i>
            ))}
          </span>
          <span className="lg__bar">
            {LANG_LINES.map(([code, name, rest], i) => (
              <i key={code} className={`lg__line lg__line--${i}`} lang={code.toLowerCase()}>
                <b>{name}</b>
                {rest}
              </i>
            ))}
          </span>
        </div>
      </FeatureArt>
    </div>
  );
}

/** How many of the viewers reached each quarter. Illustrative, and labelled as a chart rather than a result. */
const QUARTERS: Array<[string, number]> = [
  ["25%", 100],
  ["50%", 84],
  ["75%", 66],
  ["100%", 52],
];

/**
 * A player on somebody else's page, and what it reports back.
 *
 * The page is drawn as a page — an address bar and lines of text — so the
 * player inside it reads as embedded rather than as the product's own screen.
 */
export function ShareViz() {
  return (
    <div className="show__art">
      <FeatureArt>
        <div className="sh">
          <div className="sh__page">
            <span className="sh__addr">yoursite.com/product</span>
            <i className="sh__text" style={{ "--w": "62%" } as CSSProperties} />
            <span className="sh__player">
              <i className="sh__play" />
              <span className="sh__lang">DE</span>
            </span>
            <i className="sh__text" style={{ "--w": "48%" } as CSSProperties} />
          </div>
          <div className="sh__stats">
            <span className="sh__k">Watched to</span>
            <span className="sh__bars">
              {QUARTERS.map(([label, h], i) => (
                <span key={label} className="sh__col">
                  <i style={{ "--h": `${h}%`, "--d": `${1 + i * 0.15}s` } as CSSProperties} />
                  <small>{label}</small>
                </span>
              ))}
            </span>
          </div>
        </div>
      </FeatureArt>
    </div>
  );
}
