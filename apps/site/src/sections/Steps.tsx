import type { ReactNode } from "react";
import { CutCollapse, NarrationWave, RecordRoutes } from "../viz/StepViz";

/**
 * One stage of the pipeline.
 *
 * The numeral is decoration — `aria-hidden`, with the order announced separately
 * — because it is drawn at roughly 1.2:1 against the card. Losing the "1.0 —"
 * prefix from the label is what made that necessary: the step order would
 * otherwise live only in something a screen reader cannot see.
 */
function Step({
  numeral,
  index,
  label,
  heading,
  children,
}: {
  numeral: string;
  index: number;
  label: string;
  heading: string;
  children: ReactNode;
}) {
  return (
    <article className="stage">
      <div className="stage__body">
        <p className="stage__num" aria-hidden="true">
          {numeral}
        </p>
        <span className="vh">Step {index} of 3.</span>
        <p className="stage__no">
          <span>{label}</span>
        </p>
        <h3>{heading}</h3>
      </div>
      {children}
    </article>
  );
}

export function Steps() {
  return (
    <section className="section wrap rule-top" id="how">
      <h2>{"Three steps. You do the first one."}</h2>
      <p className="lede" style={{ marginTop: "var(--space-md)" }}>
        {"No timeline to learn. No frames to trim. No second take."}
      </p>

      <div className="stages">
        <Step numeral="01" index={1} label={"RECORD OR UPLOAD"} heading={"Bring a file, or record it in Chrome"}>
          <RecordRoutes />
        </Step>

        <Step
          numeral="02"
          index={2}
          label={"CUT & SCRIPT"}
          heading={"It cuts the dead air and shows you every cut first."}
        >
          <CutCollapse />
        </Step>

        <Step
          numeral="03"
          index={3}
          label={"NARRATE & EXPORT"}
          heading={"An AI voice reads it. You export a finished MP4."}
        >
          <NarrationWave />
        </Step>
      </div>
    </section>
  );
}
