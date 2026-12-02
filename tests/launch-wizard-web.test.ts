import { describe, expect, it } from "vitest";
import { defaultBrandKit, launchPageSeconds, launchTemplates } from "@veyso/core";
import {
  canLeaveAbout,
  emptySite,
  hostOf,
  recapLines,
  siteFailure,
  siteOwnLook,
  startRequest,
  type AboutState,
  uploadColorsFrom,
} from "../apps/web/src/launch/wizard.js";

const apiError = (code: string, details?: unknown) => Object.assign(new Error("x"), { status: 502, code, details });

describe("why a site couldn't be read", () => {
  it.each([401, 403, 429, 503])("says a %i blocks automated readers, and offers AI", (status) => {
    expect(siteFailure(apiError("site_error", { status }), "https://www.canva.com/")).toEqual({
      host: "canva.com",
      message: "canva.com blocks automated readers, so we couldn't read it.",
      offerAi: true,
    });
  });

  it("names any other status", () => {
    expect(siteFailure(apiError("site_error", { status: 500 }), "acme.com").message).toBe(
      "acme.com answered with an error (500), so we couldn't read it.",
    );
  });

  it("says a slow site took too long", () => {
    expect(siteFailure(apiError("site_timeout"), "zomato.com")).toMatchObject({
      message: "zomato.com took too long to answer.",
      offerAi: true,
    });
  });

  it.each(["site_unreachable", "bad_url", "bad_scheme", "not_public", "unresolvable"])(
    "asks to check the address for %s, with no AI offer",
    (code) => {
      expect(siteFailure(apiError(code), "acme.cmo")).toEqual({
        host: "acme.cmo",
        message: "Couldn't find acme.cmo. Check the address.",
        offerAi: false,
      });
    },
  );

  it("says something plain for a reason it doesn't know, and still offers AI", () => {
    expect(siteFailure(apiError("too_many_redirects"), "notion.so")).toEqual({
      host: "notion.so",
      message: "We couldn't read notion.so.",
      offerAi: true,
    });
    expect(siteFailure(new TypeError("Failed to fetch"), "notion.so").offerAi).toBe(true);
  });

  it("says when the page had almost no words", () => {
    expect(emptySite("app.acme.com")).toEqual({
      host: "app.acme.com",
      message: "We read app.acme.com but found almost no words on it.",
      offerAi: true,
    });
  });

  it("finds the host in what people type", () => {
    expect(hostOf("www.Canva.com/pricing")).toBe("canva.com");
    expect(hostOf("not a url at all")).toBe("not a url at all");
  });
});

const about = (over: Partial<AboutState> = {}): AboutState => ({
  source: "website",
  website: "canva.com",
  siteRead: false,
  summary: null,
  look: null,
  siteLook: siteOwnLook,
  name: "",
  topic: "",
  ...over,
});
const summary = { name: "Canva", summary: "Canva is an online design tool for teams.", sources: [] };
const colors = { accent: "#0e7c66", accentAlt: "#7d2ae8", background: "#ffffff", text: "#10151c" };

describe("leaving the About step", () => {
  it("needs a read site, on the website tab", () => {
    expect(canLeaveAbout(about())).toBe(false);
    expect(canLeaveAbout(about({ siteRead: true }))).toBe(true);
  });

  it("needs a summary and a look on the AI path", () => {
    expect(canLeaveAbout(about({ summary }))).toBe(false);
    expect(canLeaveAbout(about({ summary, look: { kind: "kit" } }))).toBe(true);
  });

  it("needs the upload to have finished before an uploaded look counts", () => {
    const upload = { kind: "upload" as const, logoKey: null, logoUrl: null, colors };
    expect(canLeaveAbout(about({ summary, look: upload }))).toBe(false);
    expect(canLeaveAbout(about({ summary, look: { ...upload, logoKey: "brand/a.svg" } }))).toBe(true);
  });

  it("needs a summary someone hasn't emptied", () => {
    expect(canLeaveAbout(about({ summary: { ...summary, summary: "short" }, look: { kind: "kit" } }))).toBe(false);
  });

  it("needs a name and twenty characters when described, as today", () => {
    expect(canLeaveAbout(about({ source: "topic", name: "Acme", topic: "too short" }))).toBe(false);
    expect(canLeaveAbout(about({ source: "topic", name: "Acme", topic: "Acme pays invoices on arrival." }))).toBe(true);
  });
});

describe("what is sent to start the film", () => {
  const choice = { templateId: null, seconds: null };

  it("sends a read site as a site", () => {
    expect(startRequest(about({ siteRead: true, website: " canva.com " }), choice)).toEqual({ website: "canva.com" });
  });

  it("sends only what was changed about a read site's look", () => {
    const logo = { key: "brand/a.svg", url: "/assets/brand/a.svg" };
    expect(startRequest(about({ siteRead: true, siteLook: { logo, colors: null } }), choice)).toEqual({
      website: "canva.com",
      brand: { logoKey: "brand/a.svg" },
    });
    expect(startRequest(about({ siteRead: true, siteLook: { logo: null, colors } }), choice)).toEqual({
      website: "canva.com",
      brand: { colors },
    });
    expect(startRequest(about({ siteRead: true, siteLook: { logo, colors } }), choice)).toEqual({
      website: "canva.com",
      brand: { logoKey: "brand/a.svg", colors },
    });
  });

  it("sends an AI summary as a described film with its site and look", () => {
    const sent = startRequest(
      about({ summary, look: { kind: "upload", logoKey: "brand/a.svg", logoUrl: "/assets/brand/a.svg", colors } }),
      { templateId: "soft", seconds: 30 },
    );
    expect(sent).toEqual({
      name: "Canva",
      topic: summary.summary,
      website: "canva.com",
      source: "ai",
      look: { kind: "upload", logoKey: "brand/a.svg", colors },
      templateId: "soft",
      seconds: 30,
    });
  });

  it("sends a description as today, marked as described", () => {
    expect(startRequest(about({ source: "topic", name: " Acme ", topic: " Acme pays invoices. " }), choice)).toEqual({
      name: "Acme",
      topic: "Acme pays invoices.",
      source: "described",
    });
  });
});

describe("the recap", () => {
  it("says what will be made, for an AI summary", () => {
    const lines = recapLines(about({ summary, look: { kind: "none" } }), {
      templateId: launchTemplates[0]!.id,
      seconds: 30,
    });
    expect(lines).toEqual([
      { step: "about", label: "About", value: "Canva · summary written by AI, checked by you" },
      { step: "about", label: "Look", value: "No logo · the name in your brand kit's colours" },
      { step: "style", label: "Style", value: launchTemplates[0]!.name },
      { step: "length", label: "Length", value: "30 seconds" },
    ]);
  });

  it("says when the style and length are left to us", () => {
    const lines = recapLines(about({ siteRead: true }), { templateId: null, seconds: null });
    expect(lines.map((one) => one.value)).toEqual([
      "canva.com · read from the site",
      "The site's logo and colours",
      "Whichever suits it",
      `The style's own (usually ${launchPageSeconds} seconds)`,
    ]);
  });
});

describe("the recap of a read site's look", () => {
  const logo = { key: "brand/a.svg", url: "/assets/brand/a.svg" };
  const lookLine = (siteLook: AboutState["siteLook"]) =>
    recapLines(about({ siteRead: true, siteLook }), { templateId: null, seconds: null })[1]!.value;

  it("says which half is whose", () => {
    expect(lookLine({ logo, colors: null })).toBe("Your logo · the site's colours");
    expect(lookLine({ logo: null, colors })).toBe("The site's logo · your colours");
    expect(lookLine({ logo, colors })).toBe("Your logo · your colours");
  });
});

describe("the colours an upload is seeded with", () => {
  it("expands #abc and lowercases, and falls back to the default for anything the server would refuse", () => {
    const d = defaultBrandKit.colors;
    expect(uploadColorsFrom({ accent: "#ABC", accentAlt: "rgb(1, 2, 3)", background: "#A1B2C3", text: "red" })).toEqual(
      {
        accent: "#aabbcc",
        accentAlt: d.accentAlt,
        background: "#a1b2c3",
        text: d.text,
      },
    );
  });
});
