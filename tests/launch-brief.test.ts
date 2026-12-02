import { describe, expect, it } from "vitest";
import {
  launchBriefSchema,
  launchDurationSeconds,
  launchFps,
  launchSectionFrames,
  launchSections,
  launchStyleBriefs,
  launchStyles,
  splitAccent,
} from "@veyso/core";
import { launchThemes } from "../packages/remotion/src/launch/theme.js";

/**
 * The launch film a new account is given.
 *
 * A model writes the brief and the compositions draw it, and everything worth
 * testing sits on that seam. The drawing is judged by looking at it; what can
 * be pinned here is that the film's shape is sound and that no plausible model
 * output can bend it.
 */

const VALID = {
  style: "neon" as const,
  product: { name: "Veyso", tagline: "One take. Finished in minutes.", url: "veyso.io" },
  hook: [{ text: "Still editing demos", accent: "editing" }],
  problem: [{ text: "a" }, { text: "b" }, { text: "c" }],
  turn: { text: "Record once." },
  steps: [
    { label: "Record", caption: "one" },
    { label: "Reads", caption: "two" },
    { label: "Ship", caption: "three" },
  ],
  proof: [{ label: "one" }, { stat: "3 min", label: "two" }, { label: "three" }],
  close: "One take.",
};

describe("the film's shape", () => {
  it("tiles the whole duration with no gap and no overlap", () => {
    // A gap is seconds of empty frame nobody asked for; an overlap is two
    // sections drawing at once. Both are invisible in a unit test of either
    // section alone, which is why the seam is checked rather than the parts.
    expect(launchSections[0].start).toBe(0);
    expect(launchSections[launchSections.length - 1].end).toBe(launchDurationSeconds);
    for (let index = 1; index < launchSections.length; index += 1) {
      expect(launchSections[index].start, launchSections[index].key).toBe(launchSections[index - 1].end);
    }
  });

  it("gives every section a positive length", () => {
    for (const section of launchSections) {
      expect(section.end - section.start, section.key).toBeGreaterThan(0);
    }
  });

  it("tiles exactly in frames too, which is what Sequence is given", () => {
    // Seconds tiling does not imply frames tiling — rounding at each boundary
    // can leave a one-frame hole, and one black frame mid-film is a flicker.
    let next = 0;
    for (const section of launchSections) {
      const { from, durationInFrames } = launchSectionFrames(section.key);
      expect(from, section.key).toBe(next);
      next = from + durationInFrames;
    }
    expect(next).toBe(launchDurationSeconds * launchFps);
  });

  it("refuses a section it does not have", () => {
    // @ts-expect-error -- the point is the runtime guard behind the type.
    expect(() => launchSectionFrames("outro")).toThrow();
  });
});

describe("the accent in a line", () => {
  it("splits around the accented span", () => {
    expect(splitAccent({ text: "Still editing demos", accent: "editing" })).toEqual({
      before: "Still ",
      accent: "editing",
      after: " demos",
    });
  });

  it("matches without regard to case, and shows the line's own case", () => {
    // A model asked for a substring hands back "Editing" as often as
    // "editing". Matching loosely and then slicing from the line means the
    // emphasis lands and the capitalisation stays as written.
    const split = splitAccent({ text: "Still editing demos", accent: "EDITING" });
    expect(split.accent).toBe("editing");
  });

  it("keeps the whole line when the accent is not in it", () => {
    // The common failure: the model paraphrases the span. Losing an emphasis
    // is acceptable; dropping the line, or throwing mid-render, is not.
    const split = splitAccent({ text: "Still editing demos", accent: "rewriting" });
    expect(split).toEqual({ before: "Still editing demos", accent: "", after: "" });
  });

  it("keeps the whole line when there is no accent at all", () => {
    expect(splitAccent({ text: "by hand?" })).toEqual({ before: "by hand?", accent: "", after: "" });
  });

  it("reassembles into exactly the original line", () => {
    // Whatever the split does, the words on screen must be the words written.
    for (const accent of ["editing", "EDITING", "missing", undefined]) {
      const line = { text: "Still editing demos", accent };
      const split = splitAccent(line);
      expect(split.before + split.accent + split.after).toBe(line.text);
    }
  });
});

describe("what a model is allowed to hand back", () => {
  it("accepts a well-formed brief", () => {
    expect(launchBriefSchema.parse(VALID).style).toBe("neon");
  });

  it("insists on exactly three of each of the three-beat sections", () => {
    // These sections are drawn as three tiles on fixed timings. A fourth has
    // nowhere to go and two leaves a hole, so the count is enforced where the
    // response is parsed rather than discovered by the renderer.
    for (const key of ["problem", "steps", "proof"] as const) {
      const short = { ...VALID, [key]: VALID[key].slice(0, 2) };
      const long = { ...VALID, [key]: [...VALID[key], VALID[key][0]] };
      expect(launchBriefSchema.safeParse(short).success, `${key} short`).toBe(false);
      expect(launchBriefSchema.safeParse(long).success, `${key} long`).toBe(false);
    }
  });

  it("refuses a style that is not one of the three", () => {
    expect(launchBriefSchema.safeParse({ ...VALID, style: "brutalist" }).success).toBe(false);
  });

  it("caps every line, because the layout has no scrollbar", () => {
    // Type is set at 158px across a 1920 frame. A 300-character "hook" does
    // not wrap gracefully, it fills the screen — so the limit is part of the
    // contract with the model, not a suggestion in the prompt.
    expect(launchBriefSchema.safeParse({ ...VALID, hook: [{ text: "x".repeat(200) }] }).success).toBe(false);
    expect(launchBriefSchema.safeParse({ ...VALID, close: "x".repeat(200) }).success).toBe(false);
  });

  it("lets a proof point have no statistic", () => {
    // Deliberate. A required number is an invitation to invent one, and an
    // invented metric in a launch video is a lie that reaches customers.
    const parsed = launchBriefSchema.parse(VALID);
    expect(parsed.proof.filter((point) => point.stat === undefined)).toHaveLength(2);
  });
});

describe("the three styles", () => {
  it("has a theme and a description for every style, and no others", () => {
    // The model picks by reading the descriptions; the renderer draws by
    // reading the themes. A style in one and not the other is a brief nobody
    // can render or a look nobody will pick.
    expect(Object.keys(launchThemes).sort()).toEqual([...launchStyles].sort());
    expect(Object.keys(launchStyleBriefs).sort()).toEqual([...launchStyles].sort());
  });

  it("never emits a shadow the browser exporter would draw wrongly", () => {
    // The same rule the card shadows follow. The browser renderer's shadow
    // parser reads offset, offset and blur, discards a fourth length, and
    // strips `inset` before parsing — so a spread comes out small and an inset
    // shadow is drawn outside. These films render on the worker today, but a
    // glow that silently changes shape on the free path is a trap to walk into
    // later, not a constraint to discover then.
    for (const [name, theme] of Object.entries(launchThemes)) {
      const bloom = theme.bloom(theme.accent);
      if (bloom === undefined) continue;
      const lengths = bloom.replace(/rgba?\([^)]*\)/g, "").match(/-?\d+(\.\d+)?px/g) ?? [];
      expect(lengths.length, `${name}: ${bloom}`).toBe(3);
      expect(bloom.toLowerCase(), name).not.toContain("inset");
    }
  });

  it("gives each style its own ground and its own display face", () => {
    // Three styles that shared a background or a typeface would be one style
    // in three accent colours, which is not what is being offered.
    const grounds = Object.values(launchThemes).map((theme) => theme.ground);
    const faces = Object.values(launchThemes).map((theme) => theme.display);
    expect(new Set(grounds).size).toBe(launchStyles.length);
    expect(new Set(faces).size).toBe(launchStyles.length);
  });
});
