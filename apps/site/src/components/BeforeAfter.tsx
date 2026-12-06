import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * The real thing: a raw screen recording on the left, the video Veyso returned
 * on the right, wiping between them.
 *
 * Both files are the same 38.66s and the same 1600×900, and they are driven off
 * one clock — the finished side is the master, the raw side is corrected back to
 * it whenever the two drift more than a frame or two apart. That matters because
 * the whole claim of the control is "same moment, two versions"; two videos left
 * to free-run would quietly stop comparing anything.
 *
 * The raw take was encoded scale-then-crop rather than with a fixed crop: the
 * source changes frame size 0.4s in (3456×1984 → 3456×1880, the browser's own
 * sharing bar appearing), which invalidates a crop pinned to source dimensions.
 */
/**
 * Imported rather than referenced from `public/`, so the build content-hashes
 * the filenames.
 *
 * These sat at fixed paths under a 7-day cache rule, which meant replacing the
 * demo did not reach anyone who had already seen the old one — the URL was
 * identical, so the browser never asked. Hashed names change when the bytes
 * change, which is also what lets them be cached forever instead of for a week.
 */
import beforeSrc from "../assets/demo/veyso-before.mp4";
import afterSrc from "../assets/demo/veyso-after.mp4";
import beforePoster from "../assets/demo/veyso-before.jpg";
import afterPoster from "../assets/demo/veyso-after.jpg";

const BEFORE_SRC = beforeSrc;
const AFTER_SRC = afterSrc;
const BEFORE_POSTER = beforePoster;
const AFTER_POSTER = afterPoster;

/** Past this the two are visibly out of step, so the raw side is snapped back. */
const MAX_DRIFT = 0.25;

export function BeforeAfter() {
  const [pos, setPos] = useState(50);
  const stageRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<HTMLVideoElement>(null);
  const afterRef = useRef<HTMLVideoElement>(null);
  const leftTag = useRef<HTMLSpanElement>(null);
  const rightTag = useRef<HTMLSpanElement>(null);
  const [hidden, setHidden] = useState({ left: false, right: false });

  // `wantPlay` is the visitor's intention; whether the videos are actually
  // running also depends on being on screen. Keeping the two separate is what
  // stops a scroll-away from silently undoing a deliberate press of play.
  const [wantPlay, setWantPlay] = useState(true);
  const [sound, setSound] = useState(false);

  // A label whose own side is too narrow to hold it goes, rather than being
  // sliced through the middle — a cut-through pill reads as a rendering fault.
  useEffect(() => {
    const measure = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const width = stage.clientWidth;
      const left = width * (pos / 100);
      const pad = 24;
      setHidden({
        left: left < (leftTag.current?.offsetWidth ?? 0) + pad,
        right: width - left < (rightTag.current?.offsetWidth ?? 0) + pad,
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [pos]);

  // Two looping videos are a lot of motion. If the visitor asked for less of it,
  // both hold their poster frame and the play button is theirs to press.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setWantPlay(false);
  }, []);

  // Off screen, both stop. A demo playing behind the run-it-yourself section costs the
  // visitor battery and decodes two 1600×900 streams for nobody.
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const io = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? false), {
      threshold: 0.15,
    });
    io.observe(stage);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const a = afterRef.current;
    const b = beforeRef.current;
    if (!a || !b) return;
    if (wantPlay && inView) {
      // Autoplay is refused in plenty of settings. If it is, reflect that in the
      // button rather than leaving it claiming to be playing.
      void Promise.all([a.play(), b.play()]).catch(() => setWantPlay(false));
    } else {
      a.pause();
      b.pause();
    }
  }, [wantPlay, inView]);

  // The narration belongs to the finished side, so it is tied to how much of
  // that side is showing: drag toward the raw take and the voice goes with it.
  // Sound that keeps playing over a pane you have wiped away is sound detached
  // from the thing it belongs to.
  //
  // The raw take does carry its own audio, and it is deliberately not played —
  // the control is about what Veyso added, not a second thing to listen to.
  useEffect(() => {
    const a = afterRef.current;
    if (!a) return;
    const showing = Math.max(0, Math.min(1, (100 - pos) / 100));
    // Curved rather than linear: at the halfway resting position a linear ramp
    // leaves the voice at half volume, which reads as a fault rather than a mix.
    const vol = Math.pow(showing, 0.45);
    a.volume = vol;
    a.muted = !sound || vol < 0.02;
  }, [pos, sound]);

  const sync = useCallback(() => {
    const a = afterRef.current;
    const b = beforeRef.current;
    if (!a || !b) return;
    if (Math.abs(b.currentTime - a.currentTime) > MAX_DRIFT) b.currentTime = a.currentTime;
  }, []);

  return (
    <figure className="ba" aria-labelledby="ba-cap">
      <div className="ba__stage" ref={stageRef} style={{ "--pos": `${pos}%` } as CSSProperties}>
        <div className="ba__pane ba__pane--after">
          <video
            className="ba__vid"
            ref={afterRef}
            src={AFTER_SRC}
            poster={AFTER_POSTER}
            muted
            loop
            playsInline
            preload="metadata"
            onTimeUpdate={sync}
            aria-label="The finished video Veyso returned"
          />
          <span className={`ba__tag ba__tag--r${hidden.right ? " is-out" : ""}`} ref={rightTag}>
            {"With Veyso"}
          </span>
        </div>
        <div className="ba__pane ba__pane--before">
          <video
            className="ba__vid"
            ref={beforeRef}
            src={BEFORE_SRC}
            poster={BEFORE_POSTER}
            muted
            loop
            playsInline
            preload="metadata"
            aria-hidden="true"
          />
          <span className={`ba__tag ba__tag--l${hidden.left ? " is-out" : ""}`} ref={leftTag}>
            {"Raw recording"}
          </span>
        </div>
        <div className="ba__line" />
        <div className="ba__grip" aria-hidden="true">
          ↔
        </div>
        <input
          className="ba__range"
          type="range"
          min={0}
          max={100}
          step={1}
          value={pos}
          onChange={(e) => setPos(Number(e.target.value))}
          aria-label="Wipe between the raw recording and the finished video"
        />
        {/* After the range in the DOM, so these take their own clicks instead of
            the wipe swallowing them. */}
        <div className="ba__controls">
          <button type="button" className="ba__btn" onClick={() => setWantPlay((p) => !p)} aria-pressed={wantPlay}>
            <span aria-hidden="true">{wantPlay ? "❙❙" : "▶"}</span>
            <span className="vh">{wantPlay ? "Pause both videos" : "Play both videos"}</span>
          </button>
          <button
            type="button"
            className="ba__btn ba__btn--wide"
            onClick={() => setSound((s) => !s)}
            aria-pressed={sound}
          >
            <span aria-hidden="true">{sound ? "Sound on" : "Hear the narration"}</span>
            <span className="vh">
              {sound ? "Mute the finished video" : "Unmute the finished video to hear the AI narration"}
            </span>
          </button>
        </div>
      </div>
      <dl className="ba__facts">
        <div className="ba__fact">
          <dt className="ba__fact-k">What went in</dt>
          <dd className="ba__fact-v tnum">1:24</dd>
        </div>
        <div className="ba__fact">
          <dt className="ba__fact-k">What came back</dt>
          <dd className="ba__fact-v tnum">0:38</dd>
        </div>
        <div className="ba__fact ba__fact--cost">
          <dt className="ba__fact-k">What it cost to make</dt>
          <dd className="ba__fact-v tnum">Under $1</dd>
        </div>
      </dl>

      <figcaption className="ba__note" id="ba-cap">
        <b>{"Drag to compare."}</b> Left is the take as it came off the recorder. Right is what Veyso sent back — cut,
        scripted and narrated. Nobody opened an editor.{" "}
        {/* The one place on the page where somebody has just watched the claim
            be true and has nowhere to go with it. A text link rather than a
            button: the hero already has the button, and a second filled orange
            control competing with it here would only split the press. It leads
            further into the page rather than out of it, because what follows a
            30-second proof is the long version of the same proof, not a form. */}
        <a className="ba__more" href="#example" data-cta="hero-to-example">
          {"See exactly what it cut"}
          <span aria-hidden="true"> ↓</span>
        </a>
      </figcaption>
    </figure>
  );
}
