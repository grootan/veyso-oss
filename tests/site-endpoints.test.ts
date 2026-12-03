import { afterEach, describe, expect, it, vi } from "vitest";
import { appUrl, interestEndpoint, startUrl } from "../apps/site/src/appUrl.js";

/**
 * Where the marketing site sends people, and where its one form posts.
 *
 * The site ships as a static bundle and learns both at run time from
 * `window.VEYSO_SITE_CONFIG`, which nginx writes from its own environment. That
 * means the interesting cases are the ones where the environment is wrong —
 * unset, or a template nobody substituted — and those are the ones that reach a
 * visitor as a button going nowhere.
 */
const config = (value: Record<string, string> | undefined) => vi.stubGlobal("window", { VEYSO_SITE_CONFIG: value });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("where the form posts", () => {
  it("follows the application, so one address is configured rather than two", () => {
    config({ appUrl: "https://veyso.example.com" });

    // The portal's nginx proxies /api/ to the API, so knowing where the portal
    // is, is knowing where the endpoint is. A second variable for the same
    // endpoint would only be a second thing to get wrong.
    expect(interestEndpoint()).toBe("https://veyso.example.com/api/interest");
  });

  it("moves with it, rather than being pinned to today's address", () => {
    config({ appUrl: "https://other.example.com" });
    expect(interestEndpoint()).toBe("https://other.example.com/api/interest");
  });

  it("can still be sent somewhere else entirely", () => {
    // A form service, if the API is ever not the right destination.
    config({ appUrl: "https://veyso.example.com", interestEndpoint: "https://forms.example.com/x" });
    expect(interestEndpoint()).toBe("https://forms.example.com/x");
  });

  it("ignores a template nobody substituted", () => {
    // envsubst leaves the literal behind when the variable is not in its filter,
    // and a form posting to `${VEYSO_INTEREST_ENDPOINT}` fails for every visitor.
    config({ appUrl: "https://veyso.example.com", interestEndpoint: "${VEYSO_INTEREST_ENDPOINT}" });
    expect(interestEndpoint()).toBe("https://veyso.example.com/api/interest");
  });

  it("still has somewhere to post when nothing is configured at all", () => {
    config(undefined);
    expect(interestEndpoint()).toBe("http://localhost:8080/api/interest");
  });
});

describe("where the buttons go", () => {
  it("sends somebody straight to making one, not to a dashboard", () => {
    config({ appUrl: "https://veyso.example.com" });
    expect(startUrl()).toBe("https://veyso.example.com/projects/new");
  });

  it("does not double the slash when the address carries one", () => {
    config({ appUrl: "https://veyso.example.com/" });
    expect(appUrl("/projects/new")).toBe("https://veyso.example.com/projects/new");
  });

  it("falls back to the app on a default install rather than nowhere", () => {
    // A site served without the variable is still a site whose buttons should
    // work; the app as Docker Compose runs it is where they go.
    config({});
    expect(startUrl()).toBe("http://localhost:8080/projects/new");
  });
});
