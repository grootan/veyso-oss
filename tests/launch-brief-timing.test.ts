import { describe, expect, it } from "vitest";
import { launchDurationSeconds, launchFps, launchSectionFramesFrom } from "@veyso/core";
import { calculateLaunchMetadata, sampleLaunchBrief } from "@veyso/remotion";

describe("the fallback film's sections", () => {
  const beats = [0, 8.4, 17.2, 23, 38.1, 47.5, 52];

  it("tile the film from the voice's beats", () => {
    const frames = launchSectionFramesFrom(beats);
    expect(frames.map((one) => one.key)).toEqual(["hook", "problem", "turn", "steps", "proof", "close"]);
    expect(frames[0]).toEqual({ key: "hook", from: 0, durationInFrames: Math.round(8.4 * launchFps) });
    for (let index = 1; index < frames.length; index += 1) {
      expect(frames[index]!.from).toBe(frames[index - 1]!.from + frames[index - 1]!.durationInFrames);
    }
    const last = frames.at(-1)!;
    expect(last.from + last.durationInFrames).toBe(Math.round(52 * launchFps));
  });

  it("set the composition's length, which is otherwise fixed", () => {
    expect(calculateLaunchMetadata({ props: { brief: sampleLaunchBrief } }).durationInFrames).toBe(
      Math.round(launchDurationSeconds * launchFps),
    );
    const sections = launchSectionFramesFrom(beats);
    expect(calculateLaunchMetadata({ props: { brief: sampleLaunchBrief, sections } }).durationInFrames).toBe(
      Math.round(52 * launchFps),
    );
  });
});
