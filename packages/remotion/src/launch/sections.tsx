import React from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { LaunchBrief } from "@veyso/core";
import { fade, type LaunchTheme } from "./theme.js";
import { Eyebrow, KineticLine, Rise, settle } from "./type.js";

/**
 * The six beats.
 *
 * Every section fills the frame, is handed its own theme, and is mounted for
 * exactly its own span — so a section only ever reasons about frames from its
 * own start, and none of them can run over another.
 */

interface SectionProps {
  brief: LaunchBrief;
  theme: LaunchTheme;
}

const centred: React.CSSProperties = {
  justifyContent: "center",
  alignItems: "center",
  padding: "0 150px",
};

/* ── 1. Hook ─────────────────────────────────────────────── 0–8s ── */

/**
 * A caret that blinks on the beat, for the terminal style only.
 *
 * Tied to the frame rather than to a CSS animation: the renderer screenshots
 * frames, and a CSS keyframe animation's phase at screenshot time is not
 * something the encoder promises to keep.
 */
const Caret: React.FC<{ theme: LaunchTheme; size: number }> = ({ theme, size }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const on = Math.floor(frame / (fps * 0.5)) % 2 === 0;
  return (
    <span
      style={{
        display: "inline-block",
        width: size * 0.5,
        height: size * 0.92,
        marginLeft: size * 0.14,
        verticalAlign: "text-bottom",
        background: theme.accent,
        opacity: on ? 1 : 0,
        boxShadow: theme.bloom(theme.accent),
      }}
    />
  );
};

export const HookSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const size = brief.hook.length > 1 ? 132 : 158;
  return (
    <AbsoluteFill style={{ ...centred, flexDirection: "column", gap: 10 }}>
      <Rise delay={4} out={420} distance={26} style={{ marginBottom: 30 }}>
        <Eyebrow theme={theme}>{brief.product.name}</Eyebrow>
      </Rise>
      {brief.hook.map((line, index) => (
        <div key={index} style={{ position: "relative" }}>
          <KineticLine line={line} theme={theme} size={size} delay={20 + index * 22} out={420} />
          {brief.style === "terminal" && index === brief.hook.length - 1 ? (
            <span style={{ position: "absolute", bottom: size * 0.1, marginLeft: 6 }}>
              <Caret theme={theme} size={size * 0.7} />
            </span>
          ) : null}
        </div>
      ))}
    </AbsoluteFill>
  );
};

/* ── 2. Problem ─────────────────────────────────────────── 8–17s ── */

/**
 * Three pains, arriving in turn and staying.
 *
 * They stack rather than replace, and the ones already up fade back as the
 * next lands. Replacing would make three separate statements; stacking makes
 * one accumulating complaint, which is the point of the section — by the third
 * line the weight is meant to feel like too much.
 */
export const ProblemSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const beat = Math.round(fps * 2.3);
  return (
    <AbsoluteFill
      style={{ ...centred, flexDirection: "column", alignItems: "flex-start", gap: 34, padding: "0 210px" }}
    >
      {brief.problem.map((line, index) => {
        const delay = 10 + index * beat;
        const enter = settle(frame, fps, delay);
        // Earlier lines recede as later ones arrive, but never all the way —
        // they have to stay readable, because the pile is the argument.
        const behind = brief.problem.length - 1 - index;
        const receded = interpolate(frame, [delay + beat, delay + beat + 20], [1, 0.42], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        return (
          <div
            key={index}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 32,
              opacity: enter * (behind > 0 ? receded : 1),
              transform: `translateX(${(1 - enter) * 60}px)`,
            }}
          >
            {/*
              A rule rather than a glyph. "✗" set beside 78px type is a
              five-pixel mark that reads as dirt on the lens, and every font
              here draws it differently — a drawn bar is the same width in all
              three styles and actually visible at distance.
            */}
            <span
              style={{
                width: 42,
                height: 5,
                flexShrink: 0,
                alignSelf: "center",
                background: theme.warn,
                boxShadow: theme.bloom(theme.warn),
                borderRadius: brief.style === "terminal" ? 0 : 999,
              }}
            />
            <KineticLine
              line={line}
              theme={theme}
              size={78}
              delay={delay}
              stagger={2}
              accentColour={theme.warn}
              align="left"
            />
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

/* ── 3. Turn ────────────────────────────────────────────── 17–24s ── */

/**
 * The pivot, and the only section with a full-frame gesture.
 *
 * A rule sweeps across behind the line as it lands. One deliberate flourish in
 * fifty seconds reads as confidence; the same flourish in every section reads
 * as a template.
 */
export const TurnSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  // In seconds, not frames. Every other section derives its timings from
  // `fps`, and a pair of raw frame numbers here would be a flourish that runs
  // at double speed the first time this film is rendered at anything but 60.
  const wipe = interpolate(frame, [fps * 0.1, fps * 0.57], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.cubic),
  });
  const glow = interpolate(frame, [fps * 0.5, fps * 1.17], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <AbsoluteFill style={{ ...centred, flexDirection: "column", gap: 44 }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: "50%",
          height: 2,
          transformOrigin: "left center",
          transform: `scaleX(${wipe})`,
          background: `linear-gradient(90deg, transparent, ${theme.accent}, transparent)`,
          opacity: 0.8 - glow * 0.5,
          boxShadow: theme.bloom(theme.accent),
        }}
      />
      <KineticLine line={brief.turn} theme={theme} size={126} delay={26} out={330} accentColour={theme.good} />
      <Rise delay={64} out={330} distance={20}>
        <Eyebrow theme={theme} colour={fade(theme.accent, 0.8)}>
          {brief.product.tagline}
        </Eyebrow>
      </Rise>
    </AbsoluteFill>
  );
};

/* ── 4. Steps ───────────────────────────────────────────── 24–36s ── */

/**
 * Three tiles, and the one section that is drawn differently per style.
 *
 * This is where a style earns being a style. The copy is identical across all
 * three; what changes is whether the step reads as a glowing node on a wire, a
 * card of frosted glass tilted toward you, or a line of a checklist ticking
 * itself off.
 */
const StepTile: React.FC<{
  brief: LaunchBrief;
  theme: LaunchTheme;
  step: LaunchBrief["steps"][number];
  index: number;
  delay: number;
}> = ({ brief, theme, step, index, delay }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = settle(frame, fps, delay);
  const ticked = interpolate(frame, [delay + 20, delay + 40], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const marker =
    brief.style === "terminal" ? (
      <div
        style={{
          width: 46,
          height: 46,
          border: `2px solid ${fade(theme.good, 0.4 + ticked * 0.6)}`,
          borderRadius: 6,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 28,
          color: theme.good,
          opacity: 0.3 + ticked * 0.7,
          transform: `scale(${0.9 + ticked * 0.1})`,
        }}
      >
        {ticked > 0.5 ? "✓" : ""}
      </div>
    ) : (
      <div
        style={{
          width: 52,
          height: 52,
          borderRadius: 999,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: theme.body,
          fontSize: 24,
          fontWeight: 700,
          color: brief.style === "neon" ? theme.ground : "#FFFFFF",
          background: theme.accent,
          boxShadow: theme.bloom(theme.accent),
        }}
      >
        {index + 1}
      </div>
    );

  const glass = brief.style === "soft";
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        // Top-aligned, deliberately. Pushing the words to the bottom of the
        // tile instead aligns the captions' last lines and therefore puts the
        // three labels at three different heights — the one misalignment in
        // this section the eye actually catches. Slack falls below the text,
        // where a flat tile background hides it completely.
        gap: 26,
        padding: "52px 44px",
        borderRadius: glass ? 28 : brief.style === "terminal" ? 8 : 20,
        background: glass ? theme.surface : theme.surface,
        border: `1px solid ${theme.line}`,
        // The 3D tilt is the soft style's signature; the others sit flat and
        // rise, which suits a wire and a terminal respectively.
        transform: glass
          ? `perspective(1400px) rotateY(${(1 - enter) * 16 - 6}deg) translateY(${(1 - enter) * 50}px)`
          : `translateY(${(1 - enter) * 54}px)`,
        opacity: enter,
        backdropFilter: glass ? "blur(12px)" : undefined,
        boxShadow: glass ? "0px 22px 50px rgba(36, 31, 26, 0.12)" : undefined,
      }}
    >
      {marker}
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div
          style={{
            fontFamily: theme.display,
            fontWeight: theme.displayWeight,
            fontSize: 58,
            lineHeight: 1.06,
            letterSpacing: theme.displayTracking,
            textTransform: theme.displayTransform,
            color: theme.ink,
          }}
        >
          {step.label}
        </div>
        <div style={{ fontFamily: theme.body, fontSize: 30, lineHeight: 1.45, color: theme.muted }}>{step.caption}</div>
      </div>
    </div>
  );
};

export const StepsSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const beat = Math.round(fps * 1.5);
  // The wire the neon tiles sit on. Drawn under them, and only for neon.
  const wire = interpolate(frame, [20, 20 + beat * 3], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ ...centred, flexDirection: "column", gap: 58, padding: "0 130px" }}>
      <Rise delay={0} out={660} distance={20}>
        <Eyebrow theme={theme}>How it works</Eyebrow>
      </Rise>
      {/*
        A floor under the row. Three short captions otherwise collapse the
        tiles to the height of their text, leaving a thin band adrift in a
        1080-pixel frame — which looks like a slide, not like a film.
      */}
      <div
        style={{ position: "relative", display: "flex", gap: 34, width: "100%", alignItems: "stretch", minHeight: 470 }}
      >
        {brief.style === "neon" ? (
          <div
            style={{
              position: "absolute",
              left: "8%",
              right: "8%",
              top: 68,
              height: 2,
              transformOrigin: "left center",
              transform: `scaleX(${wire})`,
              background: `linear-gradient(90deg, ${fade(theme.accent, 0.1)}, ${theme.accent}, ${fade(theme.accent, 0.1)})`,
              boxShadow: theme.bloom(theme.accent),
            }}
          />
        ) : null}
        {brief.steps.map((step, index) => (
          <StepTile key={index} brief={brief} theme={theme} step={step} index={index} delay={16 + index * beat} />
        ))}
      </div>
    </AbsoluteFill>
  );
};

/* ── 5. Proof ───────────────────────────────────────────── 36–48s ── */

/**
 * A statistic that counts up to whatever the model wrote.
 *
 * `stat` is a string, so this animates the leading integer and leaves the rest
 * alone: "10×" counts to ten and keeps its multiplication sign, "2 min" counts
 * to two and keeps its unit, and "instant" — which has no number — is simply
 * set, because refusing to animate is better than animating to nothing.
 */
const Counter: React.FC<{ theme: LaunchTheme; stat: string; delay: number }> = ({ theme, stat, delay }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const match = /^(\d+)(.*)$/s.exec(stat);
  const progress = interpolate(frame, [delay, delay + Math.round(fps * 0.9)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const shown = match ? `${Math.round(Number(match[1]) * progress)}${match[2]}` : stat;
  return (
    <div
      style={{
        fontFamily: theme.display,
        fontWeight: theme.displayWeight,
        fontSize: 132,
        lineHeight: 1,
        letterSpacing: theme.displayTracking,
        color: theme.accent,
        textShadow: theme.bloom(theme.accent),
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {shown}
    </div>
  );
};

export const ProofSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const { fps } = useVideoConfig();
  const beat = Math.round(fps * 1.4);
  return (
    <AbsoluteFill style={{ ...centred, flexDirection: "column", gap: 62, padding: "0 150px" }}>
      <Rise delay={0} out={660} distance={20}>
        <Eyebrow theme={theme}>What changes</Eyebrow>
      </Rise>
      <div style={{ display: "flex", gap: 30, width: "100%", alignItems: "stretch", minHeight: 430 }}>
        {brief.proof.map((point, index) => (
          <Rise
            key={index}
            delay={14 + index * beat}
            out={660}
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              gap: 24,
              padding: "52px 40px",
              justifyContent: "flex-end",
              borderRadius: brief.style === "terminal" ? 8 : 22,
              background: theme.surface,
              borderTop: `2px solid ${theme.accent}`,
              border: brief.style === "soft" ? `1px solid ${theme.line}` : undefined,
            }}
          >
            {point.stat ? (
              <Counter theme={theme} stat={point.stat} delay={26 + index * beat} />
            ) : (
              <div style={{ height: 10, width: 96, background: theme.accent, boxShadow: theme.bloom(theme.accent) }} />
            )}
            <div style={{ fontFamily: theme.body, fontSize: 34, lineHeight: 1.35, color: theme.ink, fontWeight: 500 }}>
              {point.label}
            </div>
          </Rise>
        ))}
      </div>
    </AbsoluteFill>
  );
};

/* ── 6. Close ───────────────────────────────────────────── 48–50s ── */

/**
 * Two seconds, and the only thing anybody has to remember.
 *
 * Deliberately the quietest section in the film. After forty-eight seconds of
 * motion the thing that makes a name stick is that everything else stops.
 */
export const CloseSection: React.FC<SectionProps> = ({ brief, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = settle(frame, fps, 2);
  return (
    <AbsoluteFill style={{ ...centred, flexDirection: "column", gap: 24 }}>
      <div
        style={{
          fontFamily: theme.display,
          fontWeight: theme.displayWeight,
          fontSize: 150,
          lineHeight: 1,
          letterSpacing: theme.displayTracking,
          textTransform: theme.displayTransform,
          color: theme.ink,
          opacity: enter,
          transform: `scale(${0.94 + enter * 0.06})`,
        }}
      >
        {brief.product.name}
      </div>
      <Rise delay={14} distance={18}>
        <div
          style={{ fontFamily: theme.body, fontSize: 34, color: theme.accent, textShadow: theme.bloom(theme.accent) }}
        >
          {brief.close}
        </div>
      </Rise>
      <Rise delay={26} distance={14} style={{ marginTop: 18 }}>
        <Eyebrow theme={theme}>{brief.product.url}</Eyebrow>
      </Rise>
    </AbsoluteFill>
  );
};
