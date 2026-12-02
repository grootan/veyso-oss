import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@veyso/core";
import { DecisionsFrameJudge } from "@veyso/providers";

let frames: string[] = [];
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "veyso-judge-"));
  frames = await Promise.all(
    ["a", "b", "c"].map(async (name) => {
      const path = join(dir, `${name}.jpg`);
      await writeFile(path, Buffer.from(name));
      return path;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function respond(...replies: { status: number; body: unknown }[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const reply = replies[Math.min(bodies.length - 1, replies.length - 1)];
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { bodies, fetchMock };
}
const answered = (waiting: number, still: number) => ({
  status: 200,
  body: {
    answers: [
      { type: "predicate", name: "waiting", probability: waiting },
      { type: "predicate", name: "still", probability: still },
    ],
    usage: { input_tokens: 1303 },
  },
});
const noSleep = { sleep: async () => undefined };

describe("DecisionsFrameJudge", () => {
  it("sends the three frames inline, the spoken words, and both questions", async () => {
    const { bodies } = respond(answered(0.9, 0.1));
    await new DecisionsFrameJudge("sk", noSleep).judge(frames, "Just click create project");

    const body = bodies[0] as {
      model: string;
      input: { content: { type: string; text?: string; image_url?: string }[] }[];
      questions: { name: string }[];
    };
    expect(body.model).toBe("gpt-6-luna");
    const parts = body.input[0].content;
    expect(parts[0].text).toContain('Said over these frames: "Just click create project"');
    expect(parts.filter((part) => part.type === "input_image")).toHaveLength(3);
    expect(parts[1].image_url).toBe(`data:image/jpeg;base64,${Buffer.from("a").toString("base64")}`);
    expect(body.questions.map((question) => question.name)).toEqual(["waiting", "still"]);
  });

  it("says nothing is said when nothing is", async () => {
    const { bodies } = respond(answered(0.9, 0.1));
    await new DecisionsFrameJudge("sk", noSleep).judge(frames, "");
    expect(JSON.stringify(bodies[0])).toContain("Nothing is said over these frames.");
  });

  it("reads each answer by name, and the tokens billed", async () => {
    respond(answered(0.97, 0.12));
    expect(await new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).toEqual({
      waiting: 0.97,
      still: 0.12,
      inputTokens: 1303,
    });
  });

  it("gives null for a refused or missing answer, not zero", async () => {
    respond({ status: 200, body: { answers: [{ type: "refusal", name: "waiting" }], usage: { input_tokens: 9 } } });
    expect(await new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).toEqual({
      waiting: null,
      still: null,
      inputTokens: 9,
    });
  });

  it("clamps a probability a hair outside 0 to 1, so the saved judgement stays readable", async () => {
    respond({
      status: 200,
      body: {
        answers: [
          { type: "predicate", name: "waiting", probability: 1.0000001 },
          { type: "predicate", name: "still", probability: -0.00001 },
        ],
      },
    });
    expect(await new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).toEqual({
      waiting: 1,
      still: 0,
      inputTokens: 0,
    });
  });

  it("gives null for a probability that is not a finite number", async () => {
    // 1e999 parses to Infinity; JSON.stringify would have written it as null.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"answers":[{"type":"predicate","name":"waiting","probability":1e999},' +
              '{"type":"predicate","name":"still","probability":"0.5"}]}',
            { status: 200 },
          ),
      ),
    );
    expect(await new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).toEqual({
      waiting: null,
      still: null,
      inputTokens: 0,
    });
  });

  it("retries a rate limit and a server fault, then answers", async () => {
    const { fetchMock } = respond({ status: 429, body: {} }, { status: 503, body: {} }, answered(0.5, 0.5));
    await new DecisionsFrameJudge("sk", noSleep).judge(frames, "");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after four attempts", async () => {
    const { fetchMock } = respond({ status: 503, body: {} });
    await expect(new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not retry a bad request", async () => {
    const { fetchMock } = respond({ status: 400, body: { error: { message: "bad image" } } });
    await expect(new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).rejects.toThrow(/400.*bad image/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries fetch rejections and gives up after four attempts", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("retries malformed JSON in a 200 response and gives up after four attempts", async () => {
    const fetchMock = vi.fn(async () => new Response("not json", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(new DecisionsFrameJudge("sk", noSleep).judge(frames, "")).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("sleeps with exponential backoff [2000, 4000, 8000] on repeated 503 failures", async () => {
    const sleepCalls: number[] = [];
    const spy = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });
    respond({ status: 503, body: {} });
    await expect(new DecisionsFrameJudge("sk", { sleep: spy }).judge(frames, "")).rejects.toBeInstanceOf(ProviderError);
    expect(sleepCalls).toEqual([2000, 4000, 8000]);
  });
});
