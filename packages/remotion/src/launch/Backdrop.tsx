import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { LaunchStyle } from "@veyso/core";
import { fade, launchThemes } from "./theme.js";

/**
 * The layer that runs for the whole fifty seconds.
 *
 * It never cuts. Sections come and go above it, and the one continuous thing
 * underneath is what stops six beats reading as six separate cards — it is the
 * difference between a film and a slideshow.
 *
 * Everything here is a gradient. Not for purity: a `filter: blur(200px)` on a
 * full-frame element is re-rasterised on every one of 3,000 frames, and the
 * renderer has no graphics hardware, so the honest cost of a blurred orb is
 * minutes of wall clock. A radial gradient is drawn by the same compositor
 * that draws the ground, and at these radii it is indistinguishable.
 */

/** Slow, non-repeating drift. Two primes, so the loop is longer than the film. */
const drift = (frame: number, fps: number, period: number, phase = 0): number =>
  Math.sin((frame / (fps * period)) * Math.PI * 2 + phase);

export const LaunchBackdrop: React.FC<{ style: LaunchStyle }> = ({ style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const theme = launchThemes[style];

  if (style === "soft") {
    /**
     * Three pastel orbs on long, mismatched orbits. Mismatched deliberately —
     * equal periods put them back in the same arrangement every few seconds,
     * which the eye notices as a loop even when it cannot say why.
     */
    const orbs = [
      { colour: "#F5C7A9", x: 22 + drift(frame, fps, 23) * 7, y: 28 + drift(frame, fps, 19, 1.1) * 6, r: 46 },
      { colour: "#A9DFC9", x: 78 + drift(frame, fps, 29, 2.3) * 6, y: 34 + drift(frame, fps, 17, 0.4) * 7, r: 42 },
      { colour: "#C6BCEA", x: 52 + drift(frame, fps, 31, 3.7) * 9, y: 82 + drift(frame, fps, 13, 2.0) * 5, r: 50 },
    ];
    return (
      <AbsoluteFill style={{ background: theme.ground }}>
        {orbs.map((orb, index) => (
          <AbsoluteFill
            key={index}
            style={{
              background: `radial-gradient(circle at ${orb.x}% ${orb.y}%, ${orb.colour} 0%, ${fade(orb.colour, 0)} ${orb.r}%)`,
              opacity: 0.44,
            }}
          />
        ))}
      </AbsoluteFill>
    );
  }

  if (style === "terminal") {
    /**
     * A coral sweep crossing the frame, and a grid that sits still behind it.
     * The grid is what makes the sweep read as light moving over a surface
     * rather than as a shape sliding about on its own.
     */
    const sweep = (frame / (fps * 16)) % 1;
    const x = -40 + sweep * 180;
    return (
      <AbsoluteFill style={{ background: theme.ground }}>
        <AbsoluteFill
          style={{
            backgroundImage: `linear-gradient(${theme.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.line} 1px, transparent 1px)`,
            backgroundSize: "96px 96px",
            opacity: 0.45,
          }}
        />
        <AbsoluteFill
          style={{
            background: `linear-gradient(104deg, transparent ${x - 26}%, ${fade(theme.accent, 0.22)} ${x}%, transparent ${x + 26}%)`,
          }}
        />
        <AbsoluteFill
          style={{
            background: `radial-gradient(ellipse at 50% 120%, ${fade(theme.accent, 0.16)} 0%, transparent 58%)`,
          }}
        />
      </AbsoluteFill>
    );
  }

  /**
   * Neon. Warm light rising from the bottom edge, breathing slowly, with a
   * cold lime counterpoint high and right. Two temperatures rather than one is
   * what keeps a black frame from going flat.
   */
  const breath = 0.5 + drift(frame, fps, 11) * 0.5;
  return (
    <AbsoluteFill style={{ background: theme.ground }}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 120% 62% at 50% ${106 - breath * 5}%, rgba(255, 138, 46, ${0.3 + breath * 0.12}) 0%, rgba(255, 92, 20, 0.1) 34%, transparent 66%)`,
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 58% 44% at ${84 + drift(frame, fps, 27) * 4}% 8%, ${fade(theme.accent, 0.14)} 0%, transparent 60%)`,
        }}
      />
      {/* Pulls the eye back to the middle, where every section sets its type. */}
      <AbsoluteFill
        style={{ background: "radial-gradient(ellipse 80% 70% at 50% 50%, transparent 40%, rgba(0, 0, 0, 0.55) 100%)" }}
      />
    </AbsoluteFill>
  );
};
