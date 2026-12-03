import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError, type CutInput } from "@veyso/core";
import { DecisionsCutProvider, createCutProvider } from "@veyso/providers";

/**
 * The OpenAI Decisions API, answering the one question auto-cut asks: of these
 * stretches with nothing said and nothing clicked, which would a viewer skip?
 *
 * Each stretch is a predicate, and the answer is a probability rather than a
 * yes or no, so how much gets cut is a threshold this side controls.
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const candidate = (index: number, start: number, end: number) => ({
  id: `gap_${String(index).padStart(2, "0")}`,
  start,
  end,
  duration: end - start,
});

const input = (count = 2): CutInput => ({
  durationSeconds: 120,
  candidates: Array.from({ length: count }, (_, index) => candidate(index + 1, index * 4 + 2, index * 4 + 5)),
  transcript: {
    segments: [
      { start: 0, end: 2, text: "Open the reports page." },
      { start: 5, end: 6, text: "There it is." },
    ],
  },
  visualScenes: [
    {
      start: 2,
      end: 5,
      description: "A loading spinner over an empty table.",
      actions: [],
      visualQuality: "fair",
      relevance: 0.1,
    },
  ],
});

/** Answers each predicate it is asked with the probability given for its name. */
function answering(probabilities: Record<string, number | "refusal">, status = 200) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { questions: { name: string }[] };
    calls.push({ url, body, headers: init.headers as Record<string, string> });
    if (status !== 200) {
      return new Response(JSON.stringify({ error: { message: "upstream is unhappy" } }), { status });
    }
    const answers = body.questions.map(({ name }) => {
      const answer = probabilities[name];
      if (answer === "refusal") return { type: "refusal", name };
      return { type: "predicate", name, probability: answer ?? 0 };
    });
    return new Response(JSON.stringify({ answers, usage: { input_tokens: 321 } }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

const noSleep = { sleep: async () => undefined };

describe("DecisionsCutProvider", () => {
  it("asks one waiting question per removable stretch, in a request of its own", async () => {
    const calls = answering({});
    await new DecisionsCutProvider("sk-test").planCuts(input());

    // One request per stretch. A shared input listing every stretch made the
    // answers swing with how Gemini happened to word the screen: the same wait
    // scored 64% on one run and 27% on the next.
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).toBe("https://api.openai.com/v1/decisions");
      expect(call.headers.Authorization).toBe("Bearer sk-test");
      expect(call.body.model).toBe("gpt-6-luna");
      const questions = call.body.questions as { type: string; instructions: string }[];
      expect(questions).toHaveLength(1);
      expect(questions[0].type).toBe("predicate");
      expect(questions[0].instructions).toMatch(/waiting for something to load/);
    }
    expect(calls.map((call) => (call.body.questions as { name: string }[])[0].name)).toEqual(["gap_01", "gap_02"]);
  });

  it("gives each stretch only its own evidence: the words either side and the screen during it", async () => {
    const calls = answering({});
    await new DecisionsCutProvider("sk-test").planCuts(input());

    const first = String(calls[0].body.input);
    expect(first).toContain("2.0-5.0s");
    expect(first).toContain("Open the reports page.");
    expect(first).toContain("There it is.");
    expect(first).toContain("A loading spinner over an empty table.");

    // The second stretch (6-9s) overlaps no scene, so nothing on screen is claimed for it.
    const second = String(calls[1].body.input);
    expect(second).toContain("6.0-9.0s");
    expect(second).not.toContain("A loading spinner");
  });

  it("removes the stretches at or above the threshold and keeps the rest", async () => {
    answering({ gap_01: 0.82, gap_02: 0.31 });
    const result = await new DecisionsCutProvider("sk-test").planCuts(input());

    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_01"]);
    // Shown to the user, so it says how sure, not just that it was chosen.
    expect(result.remove[0].reason).toMatch(/82%/);
  });

  it("lets CUT_DECISION_THRESHOLD make it cut more or less", async () => {
    vi.stubEnv("CUT_DECISION_THRESHOLD", "0.25");
    answering({ gap_01: 0.82, gap_02: 0.31 });
    const result = await new DecisionsCutProvider("sk-test").planCuts(input());

    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_01", "gap_02"]);
  });

  it("ignores a threshold that is not a probability", async () => {
    vi.stubEnv("CUT_DECISION_THRESHOLD", "7");
    answering({ gap_01: 0.82, gap_02: 0.31 });
    const result = await new DecisionsCutProvider("sk-test").planCuts(input());

    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_01"]);
  });

  it("keeps a stretch the model refused to judge", async () => {
    answering({ gap_01: "refusal", gap_02: 0.9 });
    const result = await new DecisionsCutProvider("sk-test").planCuts(input());

    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_02"]);
  });

  it("scores every stretch, not only the ones it would cut, for a report", async () => {
    answering({ gap_01: 0.82, gap_02: "refusal" });
    const result = await new DecisionsCutProvider("sk-test").scoreCandidates(input());

    expect(result.scores).toEqual([
      { id: "gap_01", probability: 0.82 },
      // Refused, so no number to put beside it — not a zero, which would read
      // as "certainly keep".
      { id: "gap_02", probability: null },
    ]);
    expect(result.threshold).toBe(0.5);
    expect(result.inputTokens).toBe(642);
  });

  it("reports the input tokens it was billed for", async () => {
    answering({});
    const result = await new DecisionsCutProvider("sk-test").planCuts(input());

    // Two stretches, two requests, 321 tokens each.
    expect(result.usage).toEqual({ model: "gpt-6-luna", inputTokens: 642, outputTokens: 0 });
  });

  it("asks about every stretch of a long recording and keeps the answers in order", async () => {
    const calls = answering({ gap_45: 0.95 });
    const result = await new DecisionsCutProvider("sk-test").planCuts(input(45));

    const asked = calls.map((call) => (call.body.questions as { name: string }[])[0].name);
    expect(asked).toHaveLength(45);
    expect(new Set(asked).size).toBe(45);
    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_45"]);
    expect(result.usage?.inputTokens).toBe(321 * 45);
  });

  it("asks nothing when there is nothing to choose from", async () => {
    const calls = answering({});
    const result = await new DecisionsCutProvider("sk-test").planCuts(input(0));

    expect(calls).toHaveLength(0);
    expect(result.remove).toEqual([]);
  });

  it("treats a server fault as worth retrying and a bad request as not", async () => {
    answering({}, 503);
    const outage = await new DecisionsCutProvider("sk-test", undefined, noSleep)
      .planCuts(input())
      .catch((error) => error);
    expect(outage).toBeInstanceOf(ProviderError);
    expect((outage as ProviderError).retryable).toBe(true);

    answering({}, 400);
    const refused = await new DecisionsCutProvider("sk-test").planCuts(input()).catch((error) => error);
    expect(refused).toBeInstanceOf(ProviderError);
    expect((refused as ProviderError).retryable).toBe(false);
    expect((refused as ProviderError).message).toContain("upstream is unhappy");
  });

  it("retries a rate limit or a server fault on one stretch rather than dropping to the timings", async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        attempts += 1;
        if (attempts <= 2) return new Response("{}", { status: attempts === 1 ? 429 : 502 });
        const body = JSON.parse(String(init.body)) as { questions: { name: string }[] };
        const answers = [{ type: "predicate", name: body.questions[0].name, probability: 0.9 }];
        return new Response(JSON.stringify({ answers, usage: { input_tokens: 10 } }), { status: 200 });
      }),
    );
    const result = await new DecisionsCutProvider("sk-test", undefined, {
      sleep: async (ms: number) => void sleeps.push(ms),
    }).planCuts(input(1));

    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_01"]);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([2000, 4000]);
  });

  it("retries a 200 whose body is not JSON", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        attempts += 1;
        if (attempts === 1) return new Response("<html>", { status: 200 });
        const body = JSON.parse(String(init.body)) as { questions: { name: string }[] };
        const answers = [{ type: "predicate", name: body.questions[0].name, probability: 0.9 }];
        return new Response(JSON.stringify({ answers }), { status: 200 });
      }),
    );
    const result = await new DecisionsCutProvider("sk-test", undefined, noSleep).planCuts(input(1));
    expect(result.remove.map((cut) => cut.id)).toEqual(["gap_01"]);
  });

  it("starts no new stretch after one has failed for good", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        calls += 1;
        const body = JSON.parse(String(init.body)) as { questions: { name: string }[] };
        const name = body.questions[0].name;
        if (name === "gap_01") return new Response(JSON.stringify({ error: { message: "no" } }), { status: 400 });
        return new Response(JSON.stringify({ answers: [{ type: "predicate", name, probability: 0.1 }] }), {
          status: 200,
        });
      }),
    );
    await expect(new DecisionsCutProvider("sk-test", undefined, noSleep).planCuts(input(45))).rejects.toBeInstanceOf(
      ProviderError,
    );
    // The call rejects on the first failure while the rest of the pool is still
    // running, so give it time to carry on if it is going to.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Five in flight when the first fails; nowhere near all forty-five.
    expect(calls).toBeLessThan(15);
  });
});

describe("createCutProvider with CUT_PROVIDER=decisions", () => {
  it("builds the Decisions provider on the OpenAI key", () => {
    vi.stubEnv("CUT_PROVIDER", "decisions");
    expect(createCutProvider("sk-openai", "sk-anthropic").name).toBe("openai-decisions");
  });

  it("refuses to run without an OpenAI key rather than billing someone else", () => {
    vi.stubEnv("CUT_PROVIDER", "decisions");
    expect(() => createCutProvider(undefined, "sk-anthropic")).toThrow(/no OpenAI key is configured/);
  });

  it("does not send the script model's name to OpenAI", async () => {
    vi.stubEnv("CUT_PROVIDER", "decisions");
    vi.stubEnv("CUT_MODEL", "");
    const calls = answering({});
    await createCutProvider("sk-openai", "sk-anthropic", "claude-haiku-4-5").planCuts!(input());

    expect(calls[0].body.model).toBe("gpt-6-luna");
  });
});
