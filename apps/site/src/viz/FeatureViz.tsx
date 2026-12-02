import { useRef, type CSSProperties, type ReactNode } from "react";
import { useInViewLoop } from "../hooks/useInViewLoop";

/**
 * The art panel inside a feature card. Same loop as the step diagrams, smaller
 * frame, and no video layer — these illustrate a capability rather than stand
 * in for footage.
 */
export function FeatureArt({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { playing, resetting } = useInViewLoop(ref);
  const className = ["feat__art", playing && "is-playing", resetting && "is-resetting"].filter(Boolean).join(" ");

  return (
    <div className={className} ref={ref} data-viz="" aria-hidden="true">
      {children}
    </div>
  );
}

/** The frame pushes in toward the point the cursor arrives at. */
export function ZoomViz() {
  return (
    <FeatureArt>
      <div className="zm">
        <i className="zm__frame" />
        {/* A labelled control rather than an empty outline: the claim is that it
            zooms on the thing you pressed, and an unlabelled rectangle could be
            anything the frame happened to land on. */}
        <span className="zm__target">Create project</span>
        <i className="zm__ring" />
        <i className="zm__cursor" />
      </div>
    </FeatureArt>
  );
}

/** A frosted cover wipes across the line that should not ship. */
export function BlurViz() {
  return (
    <FeatureArt>
      <div className="bl">
        <i style={{ "--w": "82%" } as CSSProperties} />
        <i style={{ "--w": "64%" } as CSSProperties} />
        <i className="bl__secret" style={{ "--w": "71%" } as CSSProperties} />
        <i style={{ "--w": "55%" } as CSSProperties} />
        <span className="bl__cover" />
      </div>
    </FeatureArt>
  );
}

const CAPTION_WORDS = ["Upload", "the", "rough", "recording", "—", "that", "is", "the", "whole", "job"];

/**
 * Word by word, because word-level timing is the claim.
 *
 * Drawn on a picture with the words in a bar along the bottom, which is where a
 * caption is. Centred in an empty white box they were just a sentence, and the
 * card had to be read to know why it was there.
 */
export function CaptionViz() {
  return (
    <FeatureArt>
      <div className="cp">
        <span className="cp__pic" />
        <span className="cp__bar">
          {CAPTION_WORDS.map((word, i) => (
            <i key={i} style={{ "--d": `${0.35 + i * 0.13}s` } as CSSProperties}>
              {word}
            </i>
          ))}
        </span>
      </div>
    </FeatureArt>
  );
}

const SWATCHES = [
  { c: "#ff6900", d: "0.35s" },
  { c: "#1a1d24", d: "0.48s" },
  { c: "#7cc6ea", d: "0.61s" },
  { c: "#eef0f4", d: "0.74s" },
];

/** Swatches lift out of the frame, then become the field the frame sits on. */
export function BackdropViz() {
  return (
    <FeatureArt>
      <div className="bg">
        <span className="bg__field" />
        <span className="bg__vid" />
        {SWATCHES.map((s, i) => (
          <i key={i} className="bg__sw" style={{ "--c": s.c, "--d": s.d } as CSSProperties} />
        ))}
      </div>
    </FeatureArt>
  );
}

/**
 * The wrong line is replaced by the right one.
 *
 * Both lines are on screen, stacked, rather than one fading into the other in
 * the same place. A crossfade means that at any moment before or after the
 * animation there is one sentence and no evidence anything was changed — which
 * is the whole point of the card.
 */
export function ScriptViz() {
  return (
    <FeatureArt>
      <div className="sc">
        <i className="sc__old">Then you press the button in settings.</i>
        <i className="sc__new">
          Open Settings and press Create Project.
          <i className="sc__caret" />
        </i>
      </div>
    </FeatureArt>
  );
}

/**
 * Enough bars to span the same track the silence does.
 *
 * The wave used to be fifteen, which spanned a third of the row — so the
 * thing Veyso produced looked smaller than the nothing it started from,
 * which is the opposite of the claim.
 */
const SILENT_WAVE = [
  6, 12, 8, 15, 9, 13, 7, 14, 10, 16, 8, 11, 6, 13, 9, 15, 7, 12, 10, 14, 6, 11, 9, 16, 8, 13, 7, 15, 10, 12, 6, 14, 9,
  11,
];

/**
 * What went in, and what came back.
 *
 * A flat line for the silence and a wave for the narration written from it,
 * because the claim is a transformation and two labelled bars would only be a
 * list. The flat line is drawn rather than left empty: an absent track reads
 * as something failing to load, where a straight line reads as silence.
 */
export function SilentViz() {
  return (
    <FeatureArt>
      <div className="vo">
        <div className="vo__row">
          <span className="vo__k">You recorded</span>
          <span className="vo__flat" />
        </div>
        <div className="vo__row vo__row--on">
          <span className="vo__k">Veyso wrote</span>
          <span className="vo__wave">
            {SILENT_WAVE.map((h, i) => (
              <i key={i} style={{ "--h": `${h}px` } as CSSProperties} />
            ))}
          </span>
        </div>
      </div>
    </FeatureArt>
  );
}
