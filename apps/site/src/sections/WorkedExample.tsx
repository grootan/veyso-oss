import demoSrc from "../assets/demo/veyso-demo.mp4";
import demoPoster from "../assets/demo/veyso-demo-poster.jpg";

/**
 * How long the finished video is, read off the file rather than remembered.
 *
 * On the page because it is the one promise a visitor can check before pressing
 * play — and because "five minutes" and "five minutes and thirty-nine seconds"
 * are different kinds of claim. Update it when the video is replaced.
 */
const DEMO_LENGTH = "5:39";

/**
 * What the product did to the recording, in the order the video shows it.
 *
 * Every one of these is visible on screen above rather than asserted here,
 * which is the only reason a list like this is worth printing: a reader can
 * press play and check it.
 */
const DID = [
  "Cut the dead air and the false starts",
  "Wrote the script and spoke it",
  "Zoomed to each click, and captioned it",
  "Added the title card and the end card",
];

/**
 * Veyso's own demo, made with Veyso.
 *
 * The video leads and the list backs it up, rather than the other way round: a
 * page claiming the product finishes a recording should show a recording it
 * finished. It is also the only proof here that costs nothing to produce — it
 * needs the product and an afternoon, not a customer.
 *
 * This used to be a before-and-after: 8:40 in, 7:10 cut, 1:30 out, drawn as two
 * bars underneath. Every one of those numbers was invented, waiting for a real
 * recording to replace them, and the bars illustrated arithmetic that had never
 * happened. The real video is here now and the raw take's length is not known,
 * so the claims are the ones it can actually be checked against: how long it
 * is, and what it shows the product doing.
 */
export function WorkedExample() {
  return (
    <section className="section wrap rule-top" id="example">
      <h2>{"This page's demo was made by Veyso"}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {
          "A tour of the product, made by the product. Press play — everything you see it do to a recording is what it did to this one."
        }
      </p>

      <figure className="demo">
        <div className="demo__stage">
          {/* No `loop` and no `autoplay`: this is watched deliberately, and
              restarting it under a viewer is hostile. `preload="metadata"`
              fetches a few KB and the poster; the 11MB arrives only if somebody
              presses play, which most visitors will not. */}
          <video controls playsInline preload="metadata" poster={demoPoster}>
            <source src={demoSrc} type="video/mp4" />
          </video>
        </div>
      </figure>

      <div className="walk">
        <article className="walk__step">
          <p className="walk__k">Went in</p>
          <p className="walk__v">One recording</p>
          <p className="walk__d">Veyso itself, walked through and talked over while it was captured.</p>
        </article>

        <article className="walk__step">
          <p className="walk__k">Veyso did</p>
          <p className="walk__v">Everything after</p>
          <ul className="walk__did">
            {DID.map((what) => (
              <li key={what}>{what}</li>
            ))}
          </ul>
        </article>

        <article className="walk__step walk__step--out">
          <p className="walk__k">Came out</p>
          <p className="walk__v tnum">{DEMO_LENGTH}</p>
          <p className="walk__d">The video above, exactly as exported. Nobody opened an editor afterwards.</p>
        </article>
      </div>
    </section>
  );
}
