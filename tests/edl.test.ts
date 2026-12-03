import { describe, expect, it } from "vitest";
import { edlFromLegacyScenes, edlSchema, shownScenes, type LegacyScene } from "@veyso/core";
import { parseEdl, parseWithRetry } from "@veyso/providers";

const scene = (over: Record<string, unknown> = {}) => ({
  id: "scene_01",
  narration: "Open the dashboard.",
  source: { start: 0, end: 5 },
  action: "show",
  reason: "shows the entry point",
  confidence: 0.9,
  ...over,
});

/**
 * The EDL is the boundary between a model's opinion and anything that spends
 * money or writes a file. Everything here is a case where letting a bad
 * document through produces a video that is wrong rather than a job that fails
 * — which is the failure worth paying for tests to prevent.
 */
describe("EDL validation", () => {
  it("accepts a well-formed document", () => {
    const edl = edlSchema.parse({ version: "1.0", scenes: [scene()], cuts: [] });
    expect(edl.scenes[0].confidence).toBe(0.9);
    expect(edl.scenes[0].action).toBe("show");
  });

  it("rejects a negative timestamp", () => {
    expect(edlSchema.safeParse({ scenes: [scene({ source: { start: -2, end: 5 } })], cuts: [] }).success).toBe(false);
  });

  it("rejects a range that ends before it starts", () => {
    expect(edlSchema.safeParse({ scenes: [scene({ source: { start: 9, end: 4 } })], cuts: [] }).success).toBe(false);
  });

  it("rejects a zero-length range", () => {
    expect(edlSchema.safeParse({ scenes: [scene({ source: { start: 4, end: 4 } })], cuts: [] }).success).toBe(false);
  });

  it("rejects a confidence outside 0..1", () => {
    expect(edlSchema.safeParse({ scenes: [scene({ confidence: 1.4 })], cuts: [] }).success).toBe(false);
  });

  it("rejects an unknown action", () => {
    expect(edlSchema.safeParse({ scenes: [scene({ action: "maybe" })], cuts: [] }).success).toBe(false);
  });
});

describe("parseEdl", () => {
  const wrap = (body: unknown) => JSON.stringify(body);

  it("reads a document out of a fenced response", () => {
    const raw = "```json\n" + wrap({ scenes: [scene()], cuts: [] }) + "\n```";
    expect(parseEdl(raw).scenes).toHaveLength(1);
  });

  it("refuses malformed JSON rather than guessing", () => {
    expect(() => parseEdl("not json at all")).toThrow(/unparseable/i);
  });

  it("accepts an empty scene list — a silent recording is a true answer", () => {
    // Rejecting this failed the ingest of a screen capture with no narration,
    // and spent a retry asking the model to reconsider a fact about the file.
    expect(parseEdl(wrap({ scenes: [], cuts: [] })).scenes).toEqual([]);
  });

  it("refuses a scene beyond the end of the recording", () => {
    const raw = wrap({ scenes: [scene({ source: { start: 300, end: 400 } })], cuts: [] });
    expect(() => parseEdl(raw, 90)).toThrow(/of a 90.0s recording/);
  });

  it("allows a scene that ends a fraction past the last frame", () => {
    // Transcripts routinely do this; failing on it would reject good output.
    const raw = wrap({ scenes: [scene({ source: { start: 88, end: 90.4 } })], cuts: [] });
    expect(parseEdl(raw, 90).scenes).toHaveLength(1);
  });
});

describe("parseWithRetry", () => {
  it("returns the first answer when it is usable", async () => {
    let calls = 0;
    const out = await parseWithRetry(
      "thing",
      async () => {
        calls += 1;
        return "ok";
      },
      (raw) => raw.toUpperCase(),
    );
    expect(out).toBe("OK");
    expect(calls).toBe(1);
  });

  it("retries exactly once and succeeds", async () => {
    let calls = 0;
    const out = await parseWithRetry(
      "thing",
      async (retrying) => {
        calls += 1;
        return retrying ? "good" : "bad";
      },
      (raw) => {
        if (raw === "bad") throw new Error("nope");
        return raw;
      },
    );
    expect(out).toBe("good");
    expect(calls).toBe(2);
  });

  it("gives up after the second failure, quoting both", async () => {
    let calls = 0;
    await expect(
      parseWithRetry(
        "edit decision list",
        async () => {
          calls += 1;
          return "bad";
        },
        () => {
          throw new Error(`attempt ${calls}`);
        },
      ),
    ).rejects.toThrow(/attempt 1[\s\S]*attempt 2/);
    expect(calls).toBe(2);
  });
});

describe("backward compatibility", () => {
  const legacy: LegacyScene[] = [
    { id: "a", script: "First line.", sourceStart: 0, sourceEnd: 10 },
    { id: "b", script: "Second line.", sourceStart: 10, sourceEnd: 20 },
  ];

  it("reads scenes written before the EDL existed", () => {
    const edl = edlFromLegacyScenes(legacy);
    expect(edl.version).toBe("1.0");
    expect(edl.scenes).toHaveLength(2);
    expect(edl.scenes[0]).toMatchObject({
      id: "a",
      narration: "First line.",
      source: { start: 0, end: 10 },
      action: "show",
      confidence: 1,
    });
    expect(edl.cuts).toEqual([]);
  });

  it("drops a legacy scene with no duration rather than emitting an invalid one", () => {
    const edl = edlFromLegacyScenes([...legacy, { id: "c", script: "", sourceStart: 5, sourceEnd: 5 }]);
    expect(edl.scenes.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("produces a document the schema accepts", () => {
    expect(edlSchema.safeParse(edlFromLegacyScenes(legacy)).success).toBe(true);
  });
});

describe("shownScenes", () => {
  it("keeps show and optional, drops cut, and orders by source time", () => {
    const edl = edlSchema.parse({
      scenes: [
        scene({ id: "c", source: { start: 20, end: 25 }, action: "optional" }),
        scene({ id: "a", source: { start: 0, end: 5 }, action: "show" }),
        scene({ id: "b", source: { start: 10, end: 15 }, action: "cut" }),
      ],
      cuts: [],
    });
    expect(shownScenes(edl).map((s) => s.id)).toEqual(["a", "c"]);
  });
});
