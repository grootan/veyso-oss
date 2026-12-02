import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lookup } from "node:dns/promises";
import { buildServer } from "@veyso/api";

/**
 * DNS is stubbed, for two reasons.
 *
 * It keeps these tests off the network — otherwise a machine without DNS turns
 * "example.com is public" into "example.com does not resolve", and the suite
 * fails for a reason that has nothing to do with the code.
 *
 * More importantly it is the only way to reach the case that matters most: a
 * hostname that is perfectly public and resolves to a private address. That is
 * what a DNS-rebinding attack looks like, and it cannot be written as a literal.
 */
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

/**
 * The route that reads a brand off a website.
 *
 * Almost everything here is about refusing. Asking our server to fetch a URL a
 * user typed is a request-forgery primitive: from inside Fly's network,
 * `http://veyso-api.flycast`, the metadata address at 169.254.169.254 and every
 * other app in the organisation are reachable, and no browser could have asked
 * for any of them. The guessing is tested next door in brand-scrape.test.ts,
 * where it needs no network; this is the fence.
 */
const PAGE = `<html><head>
  <title>Example</title>
  <meta name="theme-color" content="#0f766e">
  <style>body{background:#ffffff;color:#1f2933;font-family:"Work Sans"}</style>
</head><body></body></html>`;

let app: FastifyInstance;

const ask = (website: unknown) => app.inject({ method: "POST", url: "/api/brand/from-website", payload: { website } });

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("addresses it refuses to fetch", () => {
  const refused = [
    ["localhost", "http://localhost:3000"],
    ["loopback by address", "http://127.0.0.1/"],
    ["the whole of 127/8, not just .0.1", "http://127.9.9.9/"],
    ["a private range", "http://10.1.2.3/"],
    ["another private range", "http://192.168.1.1/"],
    ["the 172.16/12 range", "http://172.20.0.5/"],
    ["cloud metadata", "http://169.254.169.254/latest/meta-data/"],
    ["carrier-grade NAT, which Fly uses", "http://100.64.0.1/"],
    ["IPv6 loopback", "http://[::1]/"],
    ["IPv6 unique-local", "http://[fd00::1]/"],
    ["our own API over flycast", "http://veyso-api.flycast/api/projects"],
    ["a .internal name", "http://something.internal/"],
  ] as const;

  for (const [what, url] of refused) {
    it(`refuses ${what}`, async () => {
      const response = await ask(url);

      expect(response.statusCode, `${url} was not refused`).toBe(400);
      // Refused before any request is made, not after reading the answer.
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    });
  }

  it("refuses a public name that resolves somewhere private", async () => {
    // Nothing about "totally-normal.example" looks wrong. The address behind it
    // is the whole of the problem, which is why the check is on what the name
    // resolves to rather than on the name.
    vi.mocked(lookup).mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }] as never);

    const response = await ask("https://totally-normal.example");

    expect(response.statusCode).toBe(400);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses a name that answers with one public address and one private", async () => {
    // The classic way past a check that stops at the first answer.
    vi.mocked(lookup).mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ] as never);

    const response = await ask("https://split-horizon.example");

    expect(response.statusCode).toBe(400);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses a scheme that is not http", async () => {
    // file:// would read the container's disk, and the URL parser accepts it
    // perfectly happily.
    for (const url of ["file:///etc/passwd", "gopher://example.com/"]) {
      const response = await ask(url);
      expect(response.statusCode, url).toBe(400);
    }
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses something that is not an address at all", async () => {
    expect((await ask("not a url at all")).statusCode).toBe(400);
    expect((await ask("")).statusCode).toBe(400);
  });
});

describe("following a redirect", () => {
  it("checks every hop, not just the address it was given", async () => {
    // The hole this closes: a public hostname that 302s to 127.0.0.1. Checking
    // the first address and then handing the rest to `redirect: "follow"` is
    // the same hole with an extra step.
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3000/admin" } }),
    );

    const response = await ask("https://example.com");

    expect(response.statusCode).toBe(400);
    // The first hop was allowed; the second was refused before it was fetched.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("gives up rather than being led on a chase", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://example.com/again" } }),
    );

    const response = await ask("https://example.com");

    expect(response.statusCode).toBe(502);
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(5);
  });
});

describe("a site it will read", () => {
  it("takes a bare domain, which is what people type", async () => {
    const response = await ask("example.com");

    expect(response.statusCode).toBe(200);
    expect(vi.mocked(fetch).mock.calls[0][0].toString()).toBe("https://example.com/");
  });

  it("answers with a kit and with how much of it was actually found", async () => {
    const body = (await ask("https://example.com")).json();

    expect(body.colors.accent).toBe("#0f766e");
    expect(body.colors.background).toBe("#ffffff");
    // So the form can say which of these are guesses rather than presenting
    // four defaults as though they had been read off the site.
    expect(body.found).toMatchObject({ declaredColour: true });
    expect(body.found.colours).toBeGreaterThan(0);
  });

  it("reports the site's own trouble as the site's, not as ours", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("nope", { status: 503 }));

    const response = await ask("https://example.com");

    // 502, not 500: nothing here failed, the far end did, and the difference
    // decides whether somebody retries or reports a bug.
    expect(response.statusCode).toBe(502);
  });

  it("names itself when it calls", async () => {
    await ask("https://example.com");

    const init = vi.mocked(fetch).mock.calls[0][1] as { headers: Record<string, string> };
    // A server admin reading a log deserves to know who called, and a site that
    // would rather not be read this way needs something to refuse.
    expect(init.headers["user-agent"]).toContain("Veyso");
  });

  it("says which status the site answered, so the page can say why", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("blocked", { status: 403 }));

    const response = await ask("https://example.com");

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: "site_error", details: { status: 403 } });
  });

  it("says when a page it read had almost no words", async () => {
    // PAGE is a head and an empty body: a shell, as far as the film is concerned.
    expect((await ask("https://example.com")).json().foundText).toBe(false);
  });

  it("says when a page it read had prose", async () => {
    const prose = "Example pays your invoices the day they arrive. ".repeat(10);
    vi.mocked(fetch).mockResolvedValue(
      new Response(`<html><head><title>Example</title></head><body><p>${prose}</p></body></html>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    expect((await ask("https://example.com")).json().foundText).toBe(true);
  });
});
