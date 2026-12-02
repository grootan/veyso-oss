import React from "react";
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { splitAccent, type LaunchLine } from "@veyso/core";
import type { LaunchTheme } from "./theme.js";

/**
 * The motion vocabulary, in one place.
 *
 * Six sections drawing their own entrances would be six slightly different
 * entrances, and "slightly different" is precisely what reads as amateur. One
 * curve, one distance, one stagger, used everywhere.
 */

/** Overdamped, so things arrive and settle rather than arriving and wobbling. */
export const settle = (frame: number, fps: number, delay: number): number =>
  spring({ frame: frame - delay, fps, config: { damping: 200, mass: 0.6, stiffness: 120 } });

/**
 * Fade and rise, the entrance every element shares.
 *
 * `out` is the frame it should begin leaving on; sections pass their own
 * length so nothing is still on screen when the next section starts drawing
 * over it.
 */
export const Rise: React.FC<{
  delay?: number;
  out?: number;
  distance?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ delay = 0, out, distance = 46, children, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = settle(frame, fps, delay);
  const leave =
    out === undefined
      ? 0
      : interpolate(frame, [out, out + 14], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: Easing.in(Easing.cubic),
        });
  return (
    <div
      style={{
        ...style,
        opacity: enter * (1 - leave),
        transform: `translateY(${(1 - enter) * distance - leave * 26}px)`,
        willChange: "transform, opacity",
      }}
    >
      {children}
    </div>
  );
};

/**
 * A headline set word by word, with one span in the accent colour.
 *
 * Word-level staggering is the difference between type that appears and type
 * that is *delivered* — the eye reads along with the animation instead of
 * being handed a finished block. Three frames apart at 60fps is fast enough
 * that a ten-word line is still fully up in half a second.
 *
 * Each word is its own inline-block so the transform applies to the word
 * rather than to the line box; the trailing space sits outside the transform,
 * or the spacing breathes as the words move.
 */
export const KineticLine: React.FC<{
  line: LaunchLine;
  theme: LaunchTheme;
  size: number;
  delay?: number;
  out?: number;
  stagger?: number;
  accentColour?: string;
  colour?: string;
  align?: React.CSSProperties["textAlign"];
}> = ({ line, theme, size, delay = 0, out, stagger = 3, accentColour, colour, align = "center" }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const parts = splitAccent(line);
  const accent = accentColour ?? theme.accent;

  // Tagged so each word keeps its index across the three spans, which is what
  // makes the stagger run left to right through the whole line.
  const words: { text: string; accented: boolean }[] = [];
  const push = (text: string, accented: boolean) => {
    for (const word of text.split(/\s+/).filter(Boolean)) words.push({ text: word, accented });
  };
  push(parts.before, false);
  push(parts.accent, true);
  push(parts.after, false);

  const leave =
    out === undefined
      ? 0
      : interpolate(frame, [out, out + 14], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: Easing.in(Easing.cubic),
        });

  return (
    <div
      style={{
        fontFamily: theme.display,
        fontWeight: theme.displayWeight,
        fontSize: size,
        lineHeight: theme.displayLeading,
        letterSpacing: theme.displayTracking,
        textTransform: theme.displayTransform,
        color: colour ?? theme.ink,
        textAlign: align,
        textWrap: "balance",
        opacity: 1 - leave,
      }}
    >
      {words.map((word, index) => {
        const enter = settle(frame, fps, delay + index * stagger);
        return (
          <span key={index} style={{ display: "inline-block", whiteSpace: "pre" }}>
            <span
              style={{
                display: "inline-block",
                opacity: enter,
                transform: `translateY(${(1 - enter) * 0.42 * size}px)`,
                color: word.accented ? accent : undefined,
                textShadow: word.accented ? theme.bloom(accent) : undefined,
                willChange: "transform, opacity",
              }}
            >
              {word.text}
            </span>
            {index < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </div>
  );
};

/** A small uppercase label — the eyebrow above a section's type. */
export const Eyebrow: React.FC<{ theme: LaunchTheme; children: React.ReactNode; colour?: string }> = ({
  theme,
  children,
  colour,
}) => (
  <div
    style={{
      fontFamily: theme.body,
      fontSize: 22,
      fontWeight: 600,
      letterSpacing: "0.22em",
      textTransform: "uppercase",
      color: colour ?? theme.muted,
    }}
  >
    {children}
  </div>
);
