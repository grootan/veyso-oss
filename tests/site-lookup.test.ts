import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "@veyso/core";
import { SITE_LOOKUP_MODEL, lookupSiteWith, readSiteLookupReply } from "@veyso/providers";

const searched = (...urls: string[]) =>
  ({
    type: "web_search_tool_result",
    tool_use_id: "t1",
    content: urls.map((url) => ({
      type: "web_search_result",
      url,
      title: url,
      encrypted_content: "x",
      page_age: null,
    })),
  }) as unknown as Anthropic.ContentBlock;
const text = (value: string) => ({ type: "text", text: value, citations: null }) as unknown as Anthropic.ContentBlock;

const summary = "Canva is an online design tool for social posts, decks and print, used by teams to stay on brand.";
const found = (sources: { title: string; url: string }[]) =>
  JSON.stringify({ found: true, name: "Canva", summary, sources });

describe("reading a lookup's reply", () => {
  it("passes a found answer through, with the sources the search really returned", () => {
    const answer = readSiteLookupReply([
      searched("https://www.canva.com/about/", "https://en.wikipedia.org/wiki/Canva"),
      text(found([{ title: "About Canva", url: "https://www.canva.com/about/" }])),
    ]);
    expect(answer).toEqual({
      found: true,
      name: "Canva",
      summary,
      sources: [{ title: "About Canva", url: "https://www.canva.com/about/" }],
    });
  });

  it("drops a source the search never returned", () => {
    const answer = readSiteLookupReply([
      searched("https://www.canva.com/about/"),
      text(
        found([
          { title: "About", url: "https://www.canva.com/about/" },
          { title: "Made up", url: "https://example.com/invented" },
        ]),
      ),
    ]);
    expect(answer.found && answer.sources.map((one) => one.url)).toEqual(["https://www.canva.com/about/"]);
  });

  it("keeps the good sources when one is malformed", () => {
    const answer = readSiteLookupReply([
      searched("https://www.canva.com/about/"),
      text(
        JSON.stringify({
          found: true,
          name: "Canva",
          summary,
          sources: [
            { title: "No address", url: "not a url" },
            { url: "https://www.canva.com/about/" },
            "a bare string",
            { title: "About", url: "https://www.canva.com/about/" },
          ],
        }),
      ),
    ]);
    expect(answer.found && answer.sources).toEqual([{ title: "About", url: "https://www.canva.com/about/" }]);
  });

  it("is not found with no sources left", () => {
    const answer = readSiteLookupReply([text(found([{ title: "Made up", url: "https://example.com/x" }]))]);
    expect(answer).toEqual({ found: false });
  });

  it("is not found when the summary is too short", () => {
    const answer = readSiteLookupReply([
      searched("https://canva.com/"),
      text(
        JSON.stringify({
          found: true,
          name: "Canva",
          summary: "Design.",
          sources: [{ title: "C", url: "https://canva.com/" }],
        }),
      ),
    ]);
    expect(answer).toEqual({ found: false });
  });

  it("is not found when the model said so", () => {
    expect(readSiteLookupReply([text('{"found": false}')])).toEqual({ found: false });
  });

  it("is not found when there is no JSON at all", () => {
    expect(readSiteLookupReply([text("I could not find this company.")])).toEqual({ found: false });
  });

  it("reads JSON split across cited text blocks, with prose around it", () => {
    const json = found([{ title: "About", url: "https://canva.com/about" }]);
    const answer = readSiteLookupReply([
      searched("https://canva.com/about"),
      text("Here it is:\n"),
      text(json.slice(0, 40)),
      text(json.slice(40)),
    ]);
    expect(answer.found).toBe(true);
  });
});

describe("the lookup call", () => {
  const reply = (content: Anthropic.ContentBlock[], stop_reason = "end_turn") => ({
    content,
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 2 } },
  });

  it("searches with the pinned model and at most five searches", async () => {
    const create = vi.fn(async () =>
      reply([searched("https://canva.com/"), text(found([{ title: "C", url: "https://canva.com/" }]))]),
    );
    const client = { messages: { create } } as unknown as Anthropic;

    const answer = await lookupSiteWith(client, { website: "https://canva.com", host: "canva.com" });

    expect(answer.found).toBe(true);
    const [body] = create.mock.calls[0] as unknown as [Anthropic.MessageCreateParams];
    expect(body.model).toBe(SITE_LOOKUP_MODEL);
    expect(body.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 5 }]);
  });

  it("carries on a paused turn and reads the whole answer", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce(reply([searched("https://canva.com/")], "pause_turn"))
      .mockResolvedValueOnce(reply([text(found([{ title: "C", url: "https://canva.com/" }]))]));
    const client = { messages: { create } } as unknown as Anthropic;

    const answer = await lookupSiteWith(client, { website: "https://canva.com", host: "canva.com" });

    expect(create).toHaveBeenCalledTimes(2);
    expect(answer.found).toBe(true);
  });

  it("reports what it cost, searches included", async () => {
    const onUsage = vi.fn();
    const client = {
      messages: { create: vi.fn(async () => reply([text('{"found":false}')])) },
    } as unknown as Anthropic;

    await lookupSiteWith(client, { website: "https://canva.com", host: "canva.com", onUsage });

    expect(onUsage).toHaveBeenCalledWith({ model: SITE_LOOKUP_MODEL, inputTokens: 10, outputTokens: 5, searches: 2 });
  });

  it("turns an API failure into a provider error", async () => {
    const client = {
      messages: { create: vi.fn(async () => Promise.reject(new Error("boom"))) },
    } as unknown as Anthropic;
    await expect(lookupSiteWith(client, { website: "https://canva.com", host: "canva.com" })).rejects.toBeInstanceOf(
      ProviderError,
    );
  });
});
