import { describe, expect, it } from "vitest";
import { buildTimeline } from "@veyso/timeline";

/**
 * A pause is silence written into the script: the narration waits, and the
 * recording carries on playing underneath it.
 *
 * That has a cost, and it is not hidden here. Lines are already placed at
 * `max(their own anchor, the end of the line before)`, so seconds added to the
 * narration push every later line further from the moment it describes. These
 * pin down both halves — that a pause does what it says, and that the drift it
 * causes is reported rather than discovered on export.
 */
const build = (
  scenes: { id: string; script: string; sourceStart: number; sourceEnd: number; pauseBefore?: number }[],
) =>
  buildTimeline({
    projectName: "Pauses",
    body: { assetKey: "body.mp4", duration: 60 },
    scenes,
    // One second of speech per line, so the arithmetic is legible.
    voiceClips: scenes.map((scene) => ({ sceneId: scene.id, assetKey: `${scene.id}.mp3`, duration: 1 })),
  });

const voice = (result: ReturnType<typeof build>) =>
  result.timeline.audio.filter((track) => track.role === "body-voice").sort((a, b) => a.startAt - b.startAt);

const lines = [
  { id: "a", script: "First.", sourceStart: 0, sourceEnd: 2 },
  { id: "b", script: "Second.", sourceStart: 10, sourceEnd: 12 },
  { id: "c", script: "Third.", sourceStart: 20, sourceEnd: 22 },
];

describe("a pause in the script", () => {
  it("changes nothing when nobody asked for one", () => {
    expect(voice(build(lines)).map((track) => track.startAt)).toEqual([0, 10, 20]);
  });

  it("holds the line back by exactly what it says", () => {
    const paused = build([lines[0], { ...lines[1], pauseBefore: 2 }, lines[2]]);
    expect(voice(paused)[1].startAt).toBe(12);
  });

  it("adds to a gap rather than being swallowed by one", () => {
    // There are already nine seconds of silence before the second line. A pause
    // asked for on top of that has to lengthen it, not disappear into it —
    // otherwise the control does nothing wherever the narration is sparse,
    // which is exactly where someone reaches for it.
    const one = voice(build([lines[0], { ...lines[1], pauseBefore: 1 }, lines[2]]))[1].startAt;
    const three = voice(build([lines[0], { ...lines[1], pauseBefore: 3 }, lines[2]]))[1].startAt;
    expect(three - one).toBe(2);
  });

  it("pushes every line after it, because the recording does not wait", () => {
    const paused = build([lines[0], { ...lines[1], pauseBefore: 15 }, lines[2]]);
    const [, second, third] = voice(paused);
    expect(second.startAt).toBe(25);
    expect(third.startAt).toBeGreaterThan(25);
  });

  it("says so when a line has been pushed off the moment it describes", () => {
    const paused = build([lines[0], { ...lines[1], pauseBefore: 15 }, lines[2]]);
    expect(paused.warnings.join(" ")).toMatch(/pause/i);
  });

  it("stays quiet when a pause costs nothing", () => {
    const paused = build([lines[0], { ...lines[1], pauseBefore: 1 }, lines[2]]);
    expect(paused.warnings.join(" ")).not.toMatch(/pause/i);
  });

  it("keeps the narration inside the recording", () => {
    const paused = build([lines[0], lines[1], { ...lines[2], pauseBefore: 300 }]);
    for (const track of voice(paused)) {
      expect(track.startAt + track.duration).toBeLessThanOrEqual(60.001);
    }
  });
});
