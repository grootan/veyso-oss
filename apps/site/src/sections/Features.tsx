import type { ReactNode } from "react";
import { BackdropViz, BlurViz, CaptionViz, ScriptViz, SilentViz, ZoomViz } from "../viz/FeatureViz";

function Feature({
  wide,
  art,
  heading,
  children,
}: {
  wide?: boolean;
  art: ReactNode;
  heading: string;
  children: ReactNode;
}) {
  return (
    <article className={`feat${wide ? " feat--wide" : ""}`}>
      {art}
      <div className="feat__body">
        <h3>{heading}</h3>
        <p>{children}</p>
      </div>
    </article>
  );
}

/**
 * The polish pass.
 *
 * Every claim here is checked against the code — focus modes in
 * `packages/core/src/action.ts`, zoom defaults in `packages/timeline/src/focus.ts`,
 * word timings in `caption.ts`, palette-derived backdrops in `backdrop.ts`, the
 * script editor in `apps/web/src/editor`. Nothing aspirational goes in this list.
 *
 * The layout is deliberately not a 3-up icon grid: one wide card leads, then two
 * uneven pairs, so the section has a shape rather than a stamp.
 */
export function Features() {
  return (
    <section className="section wrap rule-top" id="features">
      <h2>{"The parts you would have done by hand"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"Applied automatically as the video is built. Every one of them can be overridden if you disagree."}
      </p>

      <div className="feats">
        <Feature wide art={<ZoomViz />} heading={"It zooms on what you actually clicked"}>
          1.35× by default, held for a couple of seconds, easing in half a second early so the cursor arrives before the
          frame does. It knows where to go because the recorder captured the click, not because it guessed at motion.
        </Feature>

        <Feature art={<BlurViz />} heading={"And blurs what should not ship"}>
          Customer names, invoice numbers, the staging banner — anything on screen that was never meant to leave the
          building.
        </Feature>

        <Feature art={<CaptionViz />} heading={"Captions timed to the word"}>
          Not to the sentence. When the transcription returns word-level timings, the captions use them — which is what
          stops them lagging the voice.
        </Feature>

        <Feature art={<BackdropViz />} heading={"A backdrop taken from the recording itself"}>
          The palette is read out of your own screen, so the frame around the video belongs to it instead of sitting
          behind it.
        </Feature>

        <Feature art={<ScriptViz />} heading={"The script is a document. Change it."}>
          If a line is wrong, rewrite it and re-render. That does not re-run the expensive pass, so it does not cost
          anything either.
        </Feature>

        {/* Wide, and last. The grid is two columns, so a sixth ordinary card
            would sit on a row by itself — and this is the claim that most
            changes what somebody has to do before they start, which is worth
            the room. */}
        <Feature wide art={<SilentViz />} heading={"Say nothing. It writes the narration anyway."}>
          A screen recording with no voice on it is still a recording of something happening. Veyso reads the screen: a
          frame at every scene change, and twice as many when nobody spoke, because then the screen is all the script
          has to go on. It writes the narration from what it saw. No talking over your own demo, and no script to
          prepare first.
        </Feature>
      </div>
    </section>
  );
}
