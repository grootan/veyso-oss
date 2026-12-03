import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@veyso/core";
import { DECISIONS_MODEL, postDecisions } from "@veyso/providers";

/**
 * The one request both Decisions callers make: the frame judge and the
 * transcript cut provider. Retries, timeouts and error wording live here so the
 * two cannot drift apart again.
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const noSleep = { sleep: async () => undefined };

describe("postDecisions", () => {
  it("posts to the Decisions endpoint with the key, honouring OPENAI_BASE_URL", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example/v1/");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ answers: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(postDecisions("sk", { model: DECISIONS_MODEL }, noSleep)).resolves.toEqual({ answers: [] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://proxy.example/v1/decisions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk");
    expect(JSON.parse(String(init.body))).toEqual({ model: "gpt-6-luna" });
    // Every attempt has its own deadline, so a stalled connection cannot hang the pipeline.
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("backs off 2, 4 and 8 seconds and gives up after four attempts, still retryable", async () => {
    const sleeps: number[] = [];
    const fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const error = await postDecisions("sk", {}, { sleep: async (ms) => void sleeps.push(ms) }).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).retryable).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([2000, 4000, 8000]);
  });

  it("does not retry a bad request, and quotes OpenAI's reason, capped", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: "x".repeat(500) } }), { status: 400 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const error = (await postDecisions("sk", {}, noSleep).catch((e) => e)) as ProviderError;
    expect(error.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error.message).toBe(`OpenAI Decisions request failed (400): ${"x".repeat(300)}`);
  });

  it("retries a network failure and a body that is not JSON", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new Error("socket hang up");
        if (calls === 2) return new Response("<html>", { status: 200 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    await expect(postDecisions("sk", {}, noSleep)).resolves.toEqual({ ok: true });
    expect(calls).toBe(3);
  });

  it("stops at once when the caller cancels, without retrying", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      controller.abort();
      throw init.signal?.reason ?? new Error("aborted");
    });
    vi.stubGlobal("fetch", fetchMock);

    const error = (await postDecisions("sk", {}, { ...noSleep, signal: controller.signal }).catch(
      (e) => e,
    )) as ProviderError;
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
