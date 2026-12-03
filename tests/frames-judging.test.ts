import { describe, expect, it } from "vitest";
import { FrameJudgingError, judgeRecording, spokenAround, windowFor } from "@veyso/providers";

describe("windowFor", () => {
  it("is the second and its neighbours", () => {
    expect(windowFor(5, 10)).toEqual([4, 5, 6]);
  });

  it("shifts inward at either end rather than shrinking", () => {
    expect(windowFor(0, 10)).toEqual([0, 1, 2]);
    expect(windowFor(9, 10)).toEqual([7, 8, 9]);
  });

  it("never asks for frames that do not exist in a very short recording", () => {
    expect(windowFor(0, 1)).toEqual([0]);
    expect(windowFor(1, 2)).toEqual([0, 1]);
  });
});

describe("spokenAround", () => {
  const segments = [
    { start: 0, end: 2, text: " Click create. " },
    { start: 9, end: 10, text: "Later." },
  ];
  it("joins the words said within a second and a half either side", () => {
    expect(spokenAround(1, segments)).toBe("Click create.");
    expect(spokenAround(5, segments)).toBe("");
  });
});

describe("judgeRecording", () => {
  const frames = ["f0", "f1", "f2", "f3", "f4"];

  it("asks about every second, keeps the answers in order, and adds up tokens", async () => {
    const asked: string[][] = [];
    const judge = {
      model: "gpt-6-luna",
      judge: async (paths: readonly string[], spoken: string) => {
        asked.push([...paths, spoken]);
        const at = Number(paths[Math.min(1, paths.length - 1)].slice(1));
        return { waiting: at / 10, still: null, inputTokens: 100 };
      },
    };
    const { judgement, inputTokens } = await judgeRecording({ frames, segments: [], judge, concurrency: 2 });

    expect(judgement.version).toBe(1);
    expect(judgement.model).toBe("gpt-6-luna");
    expect(judgement.seconds.map((second) => second.at)).toEqual([0, 1, 2, 3, 4]);
    expect(judgement.seconds[2]).toEqual({ at: 2, waiting: 0.2, still: null });
    expect(inputTokens).toBe(500);
    expect(asked).toHaveLength(5);
  });

  it("fails the whole judgement when one second fails, so nothing partial is saved", async () => {
    const judge = {
      model: "gpt-6-luna",
      judge: async (paths: readonly string[]) => {
        if (paths.includes("f3")) throw new Error("rate limited for good");
        return { waiting: 0, still: 0, inputTokens: 1 };
      },
    };
    await expect(judgeRecording({ frames, segments: [], judge })).rejects.toThrow(/rate limited/);
  });

  it("reports the tokens spent before the failure", async () => {
    const judge = {
      model: "gpt-6-luna",
      judge: async (paths: readonly string[]) => {
        if (paths.includes("f3") && !paths.includes("f1")) throw new Error("rate limited for good");
        return { waiting: 0, still: 0, inputTokens: 10 };
      },
    };
    const error = await judgeRecording({ frames, segments: [], judge, concurrency: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(FrameJudgingError);
    expect(error.message).toMatch(/rate limited/);
    // Seconds 0, 1 and 2 succeeded (windows [0,1,2], [0,1,2], [1,2,3]); second 3 failed.
    expect(error.inputTokens).toBe(30);
  });

  it("starts no new seconds after a failure", async () => {
    const many = Array.from({ length: 10 }, (_, i) => `f${i}`);
    let calls = 0;
    const judge = {
      model: "gpt-6-luna",
      judge: async () => {
        calls += 1;
        if (calls === 3) throw new Error("boom");
        return { waiting: 0, still: 0, inputTokens: 10 };
      },
    };
    await expect(judgeRecording({ frames: many, segments: [], judge, concurrency: 1 })).rejects.toThrow(/boom/);
    expect(calls).toBe(3);
  });

  it("reports how many seconds are done, so a long run is not taken for a stalled one", async () => {
    const seen: [number, number][] = [];
    const judge = { model: "gpt-6-luna", judge: async () => ({ waiting: 0, still: 0, inputTokens: 1 }) };
    await judgeRecording({
      frames,
      segments: [],
      judge,
      concurrency: 1,
      onProgress: (done, total) => void seen.push([done, total]),
    });
    expect(seen).toEqual([
      [1, 5],
      [2, 5],
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
  });

  it("starts no new second once the job is cancelled, and saves nothing", async () => {
    const many = Array.from({ length: 10 }, (_, i) => `f${i}`);
    let calls = 0;
    const judge = {
      model: "gpt-6-luna",
      judge: async () => {
        calls += 1;
        return { waiting: 0, still: 0, inputTokens: 10 };
      },
    };
    const error = await judgeRecording({
      frames: many,
      segments: [],
      judge,
      concurrency: 1,
      onProgress: async (done) => done < 3,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(FrameJudgingError);
    expect(error.message).toMatch(/cancelled/);
    // The seconds already asked about were billed.
    expect(error.inputTokens).toBe(30);
    expect(calls).toBe(3);
  });
});
