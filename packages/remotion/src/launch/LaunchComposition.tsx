import React from "react";
import { AbsoluteFill, Audio, Sequence } from "remotion";
import {
  launchDurationSeconds,
  launchFps,
  launchSectionFrames,
  launchSections,
  type LaunchBrief,
  type LaunchSectionKey,
} from "@veyso/core";
import { LaunchBackdrop } from "./Backdrop.js";
import { launchThemes } from "./theme.js";
import { CloseSection, HookSection, ProblemSection, ProofSection, StepsSection, TurnSection } from "./sections.js";

/**
 * A type alias rather than an interface, and not a style choice: Remotion
 * requires a composition's props to satisfy `Record<string, unknown>`, and
 * only a type alias gets the implicit index signature that makes that true.
 */
export type LaunchCompositionProps = {
  brief: LaunchBrief;
  /** The voice over it. The fallback film is narrated like the generated one. */
  narrationUrl?: string;
  /** Where each section falls, from the voice; the fixed table when absent. */
  sections?: { key: LaunchSectionKey; from: number; durationInFrames: number }[];
};

const SECTION_COMPONENTS = {
  hook: HookSection,
  problem: ProblemSection,
  turn: TurnSection,
  steps: StepsSection,
  proof: ProofSection,
  close: CloseSection,
} as const;

/**
 * A fifty-second launch film, drawn from a brief a model wrote.
 *
 * The backdrop runs the whole length and the sections are sequenced over it,
 * each mounted only for its own span. Mounting rather than hiding matters:
 * every section counts frames from zero, so its animations are written against
 * its own start and cannot drift if a neighbouring section's timing changes.
 */
export const LaunchComposition: React.FC<LaunchCompositionProps> = ({ brief, narrationUrl, sections }) => {
  const theme = launchThemes[brief.style];
  return (
    <AbsoluteFill style={{ background: theme.ground }}>
      {narrationUrl ? <Audio src={narrationUrl} /> : null}
      <LaunchBackdrop style={brief.style} />
      {launchSections.map((section) => {
        const Component = SECTION_COMPONENTS[section.key];
        const { from, durationInFrames } =
          sections?.find((one) => one.key === section.key) ?? launchSectionFrames(section.key, launchFps);
        return (
          <Sequence key={section.key} from={from} durationInFrames={durationInFrames} name={section.key} layout="none">
            <Component brief={brief} theme={theme} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

/**
 * Fixed unless the voice placed the sections. Takes its props so Remotion
 * can infer the composition's prop type from it — the same shape `calculateVeysoMetadata` relies on.
 */
export const calculateLaunchMetadata = ({ props }: { props: LaunchCompositionProps }) => {
  const last = props.sections?.at(-1);
  return {
    props,
    durationInFrames: last ? last.from + last.durationInFrames : Math.round(launchDurationSeconds * launchFps),
    fps: launchFps,
    width: 1920,
    height: 1080,
  };
};

/**
 * Veyso's own launch video, as the studio's default.
 *
 * A real brief rather than lorem, so opening the studio shows what the model
 * is expected to produce — and so the copy limits in the schema are exercised
 * by something somebody actually read.
 */
export const sampleLaunchBrief: LaunchBrief = {
  style: "neon",
  product: { name: "Veyso", tagline: "One take. Finished in minutes.", url: "veyso.io" },
  hook: [{ text: "Still editing demos", accent: "editing" }, { text: "by hand?" }],
  problem: [
    { text: "Three hours for ninety seconds", accent: "Three hours" },
    { text: "A retake for every stumble", accent: "every stumble" },
    { text: "Out of date the week it ships", accent: "Out of date" },
  ],
  turn: { text: "Record once. Veyso finishes it.", accent: "Veyso finishes it." },
  steps: [
    { label: "Record", caption: "Hit the extension and walk through your product. Mistakes and all." },
    { label: "Veyso reads it", caption: "It watches the screen, writes the script, and speaks it." },
    { label: "Ship it", caption: "A finished demo with captions, zooms and a voice. No timeline." },
  ],
  proof: [
    { stat: "3 min", label: "From recording to finished video" },
    { stat: "0", label: "Editing software to learn" },
    { label: "Silent recordings get narrated automatically" },
  ],
  close: "One take. Finished in minutes.",
};
