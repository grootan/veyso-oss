import { describe, expect, it } from "vitest";
import type { AudioTrack } from "@veyso/core";
import { collidingVoiceIds, voiceLaneRows } from "./voiceLanes.js";

/**
 * The voice lane after a rewrite.
 *
 * A rewrite makes the words longer, and once they no longer fit the recording
 * the builder pulls a line back over its neighbour. That overlap used to cost
 * the narration its place: packed together with the recording's own audio,
 * which spans the entire body, the overlapping line landed on a third row below
 * the original-audio row and stopped reading as narration at all.
 */
const track = (over: Partial<AudioTrack> & Pick<AudioTrack, "id" | "role" | "startAt" | "duration">): AudioTrack =>
  ({
    enabled: true,
    trimStart: 0,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    loop: false,
    ...over,
  }) as AudioTrack;

/** Three sequential lines, one that overlaps the third, and the body's own audio. */
const afterRewrite: AudioTrack[] = [
  track({ id: "n1", role: "body-voice", startAt: 0, duration: 5 }),
  track({ id: "n2", role: "body-voice", startAt: 11, duration: 6 }),
  track({ id: "n3", role: "body-voice", startAt: 23, duration: 6 }),
  // Pulled back over n3 to keep it inside a 30.8s recording.
  track({ id: "n4", role: "body-voice", startAt: 27.8, duration: 3 }),
  track({ id: "original", role: "original", startAt: 0, duration: 30.8, enabled: false }),
];

describe("the voice lane", () => {
  it("keeps every narration row above the recording's own audio", () => {
    const rows = voiceLaneRows(afterRewrite);
    const rowOf = (id: string) => rows.findIndex((row) => row.some((candidate) => candidate.id === id));
    const lastVoiceRow = Math.max(rowOf("n1"), rowOf("n4"));
    expect(rowOf("original")).toBeGreaterThan(lastVoiceRow);
  });

  it("puts an overlapping line directly beneath its siblings, not below another lane", () => {
    const rows = voiceLaneRows(afterRewrite);
    const rowOf = (id: string) => rows.findIndex((row) => row.some((candidate) => candidate.id === id));
    expect(rowOf("n1")).toBe(0);
    expect(rowOf("n4")).toBe(1);
  });

  it("keeps sequential narration on a single row", () => {
    const rows = voiceLaneRows(afterRewrite.filter((candidate) => candidate.id !== "n4"));
    expect(rows[0].map((candidate) => candidate.id)).toEqual(["n1", "n2", "n3"]);
  });

  it("names both sides of a collision", () => {
    expect([...collidingVoiceIds(afterRewrite)].sort()).toEqual(["n3", "n4"]);
  });

  it("does not call a muted track a collision", () => {
    const muted = afterRewrite.map((candidate) =>
      candidate.id === "n4" ? { ...candidate, enabled: false } : candidate,
    );
    // Nobody hears it, so it is talking over nothing.
    expect(collidingVoiceIds(muted).size).toBe(0);
  });

  it("finds no collision in narration that simply follows on", () => {
    expect(collidingVoiceIds(afterRewrite.filter((candidate) => candidate.id !== "n4")).size).toBe(0);
  });
});
