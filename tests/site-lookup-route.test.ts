import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServer, setSiteLookup } from "@veyso/api";

let app: FastifyInstance;
const ask = (website: unknown) => app.inject({ method: "POST", url: "/api/launch-video/lookup", payload: { website } });

const summary = "Canva is an online design tool for social posts, decks and print.";

beforeAll(async () => {
  app = await buildServer();
});

afterEach(() => {
  setSiteLookup(null);
});

afterAll(async () => {
  await app?.close();
});

describe("looking a company up when its site can't be read", () => {
  it("answers with what was found, for the site's origin and bare host", async () => {
    const lookup = vi.fn(async () => ({
      found: true as const,
      name: "Canva",
      summary,
      sources: [{ title: "About", url: "https://canva.com/about" }],
    }));
    setSiteLookup(lookup);

    const response = await ask("www.canva.com/pricing");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ found: true, name: "Canva", summary });
    expect(lookup.mock.calls[0]![0]).toMatchObject({ website: "https://www.canva.com", host: "canva.com" });
  });

  it("passes a not-found answer through", async () => {
    setSiteLookup(async () => ({ found: false }));
    expect((await ask("canva.com")).json()).toEqual({ found: false });
  });

  it("says plainly when the lookup itself failed", async () => {
    setSiteLookup(async () => {
      throw new Error("upstream");
    });
    const response = await ask("canva.com");
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: "lookup_failed" });
  });

  it("refuses something that is not an address", async () => {
    setSiteLookup(async () => ({ found: false }));
    expect((await ask("ftp://canva.com")).statusCode).toBe(400);
  });

  it("refuses the eleventh lookup in an hour", async () => {
    setSiteLookup(async () => ({ found: false }));
    for (let i = 0; i < 10; i += 1) expect((await ask("canva.com")).statusCode).toBe(200);
    const eleventh = await ask("canva.com");
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json()).toMatchObject({ code: "lookup_limit" });
  });
});
