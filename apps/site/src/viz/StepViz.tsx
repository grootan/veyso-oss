import { useRef, type CSSProperties, type ReactNode } from "react";
import { useInViewLoop } from "../hooks/useInViewLoop";

/**
 * The frame every diagram sits in.
 *
 * A real `<video>` is layered over the drawing: with no `<source>` it renders
 * fully transparent, so the diagram shows through until footage is dropped in,
 * at which point the video simply covers it. All four attributes are
 * deliberate — a hero video without `muted` is one that wanted to shout at the
 * visitor, and browsers block it anyway.
 */
export function VizFrame({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const { playing, resetting } = useInViewLoop(ref);

  // The classes belong on this element, not a wrapper: the stylesheet reaches
  // the parts through `.is-playing .cut__track` and `[data-viz].is-resetting .viz`.
  const className = ["stage__media", playing && "is-playing", resetting && "is-resetting"].filter(Boolean).join(" ");

  return (
    <figure className={className} ref={ref} data-viz="">
      <div className="viz" role="img" aria-label={label}>
        {children}
      </div>
      <video autoPlay muted loop playsInline preload="metadata" />
    </figure>
  );
}

/** Two labels stacked in one row; the second replaces the first mid-animation. */
export function VizLabels({ a, b }: { a: [string, string]; b: [string, string] }) {
  return (
    <div className="viz__labels">
      <div className="viz__label viz__label--a">
        <span>{a[0]}</span>
        <span className="viz__t">{a[1]}</span>
      </div>
      <div className="viz__label viz__label--b">
        <span>{b[0]}</span>
        <span className="viz__t">{b[1]}</span>
      </div>
    </div>
  );
}

/** 01 — the two ways in: record the tab, or upload a file you already have. */
export function RecordRoutes() {
  return (
    <VizFrame label="Two ways in: upload a file you already have, or record the tab with the Chrome extension.">
      <div className="viz__labels">
        <div className="viz__label viz__label--a">
          <span>Recording</span>
          <span className="viz__t rec__live">REC</span>
        </div>
        <div className="viz__label viz__label--b">
          <span>{"Two ways in"}</span>
          <span className="viz__t">Same pipeline</span>
        </div>
      </div>
      <div className="route" aria-hidden="true">
        <span className="route__k">
          <i className="route__dot" />
          Record the tab in Chrome
        </span>
        <span className="route__bar">
          <i className="route__fill route__fill--rec" />
        </span>
      </div>
      <div className="route__or" aria-hidden="true">
        or
      </div>
      <div className="route" aria-hidden="true">
        <span className="route__k">Upload one you already have</span>
        <span className="route__bar">
          <i className="route__fill route__fill--up" />
        </span>
      </div>
    </VizFrame>
  );
}

/** The take, and what is left of it. Column widths interpolate; the rest fades. */
const CUT_SEGMENTS = ["keep", "dead", "keep", "dead", "keep", "dead", "keep"] as const;

/** 02 — dead air collapsing out of the take. */
export function CutCollapse() {
  return (
    <VizFrame label="An 8 minute 40 second take collapsing to 1 minute 30 as the dead stretches are removed.">
      <VizLabels a={["The take", "8:40"]} b={["The cut", "1:30"]} />
      <div className="cut__track" aria-hidden="true">
        {CUT_SEGMENTS.map((kind, i) => (
          <i key={i} className={`cut__seg cut__seg--${kind}`} />
        ))}
      </div>
      <div className="cut__out">7:10 removed &nbsp;·&nbsp; 1:30 kept</div>
    </VizFrame>
  );
}

/**
 * Fixed bar heights rather than random ones, so the page renders identically on
 * every load and a screenshot taken twice matches.
 */
const WAVE = [
  0.25, 0.45, 0.7, 0.95, 0.6, 0.35, 0.55, 0.8, 1, 0.75, 0.5, 0.3, 0.6, 0.85, 0.65, 0.4, 0.7, 0.9, 0.55, 0.35, 0.6, 0.45,
  0.28, 0.18,
];

/** 03 — narration laid over the finished cut, then exported. */
export function NarrationWave() {
  return (
    <VizFrame label="Narration generated across the finished cut, then exported at 1920 by 1080.">
      <VizLabels a={["Narration", "1:30"]} b={["Exported", "1920 × 1080"]} />
      <div className="wave" aria-hidden="true">
        {WAVE.map((h, i) => (
          <i key={i} style={{ "--h": h, animationDelay: `${0.35 + i * 0.035}s` } as CSSProperties} />
        ))}
      </div>
      <div className="cut__out">Written, read, rendered — 1080p, or smaller for email</div>
    </VizFrame>
  );
}
