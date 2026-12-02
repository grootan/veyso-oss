import type { LaunchStyle } from "@veyso/core";

/**
 * Three complete visual worlds, as tokens.
 *
 * Each one is a full palette and type pairing rather than an accent swap —
 * different ground, different letterforms, different rhythm — because the
 * point of offering three is that a security product and a design product get
 * films that don't look like the same film in two colours.
 *
 * Every value a section draws with comes from here. Nothing downstream writes
 * a literal colour, which is what makes a style switch actually switch the
 * style rather than mostly switch it.
 */
export interface LaunchTheme {
  /** The page. */
  ground: string;
  /** Primary text on the ground. */
  ink: string;
  /** Secondary text — captions, labels, the quieter half of a pair. */
  muted: string;
  /** The one colour that carries emphasis. Spent sparingly, per style. */
  accent: string;
  /** What a problem is drawn in. */
  warn: string;
  /** What a solution is drawn in. */
  good: string;
  /** A hairline, a rule, a pill edge. */
  line: string;
  /** Raised surfaces — step tiles, proof cards. */
  surface: string;

  display: string;
  displayWeight: number;
  /** Display faces vary wildly in how tight they want to be set. */
  displayTracking: string;
  displayTransform: "uppercase" | "none";
  /** Condensed faces need more leading than their size suggests. */
  displayLeading: number;
  body: string;

  /** A glow behind accent text, or none. Three lengths only — never a spread. */
  bloom: (colour: string) => string | undefined;
}

const NEON: LaunchTheme = {
  ground: "#000000",
  ink: "#FFFFFF",
  muted: "rgba(255, 255, 255, 0.52)",
  accent: "#C8FF3D",
  warn: "#FF4D4D",
  good: "#C8FF3D",
  line: "rgba(255, 255, 255, 0.14)",
  surface: "rgba(255, 255, 255, 0.05)",
  display: "Anton, Impact, sans-serif",
  displayWeight: 400,
  displayTracking: "-0.01em",
  displayTransform: "uppercase",
  displayLeading: 0.92,
  body: "Inter, -apple-system, Segoe UI, sans-serif",
  // The bloom is the style. Two stacked shadows read as light rather than as
  // a blurred copy of the letters.
  bloom: (colour) => `0px 0px 28px ${colour}`,
};

const SOFT: LaunchTheme = {
  ground: "#FAF6F1",
  ink: "#241F1A",
  muted: "rgba(36, 31, 26, 0.55)",
  accent: "#0F9E8E",
  warn: "#C25F45",
  good: "#0F9E8E",
  line: "rgba(36, 31, 26, 0.12)",
  surface: "rgba(255, 255, 255, 0.62)",
  display: "Outfit, Figtree, sans-serif",
  displayWeight: 700,
  displayTracking: "-0.025em",
  displayTransform: "none",
  displayLeading: 1.04,
  body: "Figtree, -apple-system, Segoe UI, sans-serif",
  // No glow on a light ground — it reads as a printing fault, not as light.
  bloom: () => undefined,
};

const TERMINAL: LaunchTheme = {
  ground: "#150A0D",
  ink: "#F4EBE6",
  muted: "rgba(244, 235, 230, 0.48)",
  accent: "#FF6B4A",
  warn: "#FF6B4A",
  good: "#5FD68C",
  line: "rgba(244, 235, 230, 0.13)",
  surface: "rgba(244, 235, 230, 0.045)",
  display: "JetBrains Mono, IBM Plex Mono, monospace",
  displayWeight: 700,
  // Monospace is already wide; tightening it is what stops a headline reading
  // as a code sample.
  displayTracking: "-0.04em",
  displayTransform: "none",
  displayLeading: 1.1,
  body: "IBM Plex Mono, JetBrains Mono, monospace",
  bloom: (colour) => `0px 0px 20px ${colour}`,
};

export const launchThemes: Record<LaunchStyle, LaunchTheme> = { neon: NEON, soft: SOFT, terminal: TERMINAL };

/**
 * A colour at an opacity.
 *
 * Hex only, because every colour above is hex and a token that silently
 * returned its input would be a fade that never faded.
 */
export function fade(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  const int = parseInt(full, 16);
  return `rgba(${(int >> 16) & 255}, ${(int >> 8) & 255}, ${int & 255}, ${alpha})`;
}
