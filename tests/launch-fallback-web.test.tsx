import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteFallback } from "../apps/web/src/launch/SiteFallback.js";
import { AiSummary } from "../apps/web/src/launch/AiSummary.js";
import { LookChoice } from "../apps/web/src/launch/LookChoice.js";

const noop = () => {};
const kitColors = { accent: "#ff6900", accentAlt: "#38bdf8", background: "#ffffff", text: "#10151c" };

describe("the notice when a site can't be read", () => {
  it("gives the reason and both ways on, with AI suggested", () => {
    const html = renderToStaticMarkup(
      <SiteFallback
        failure={{
          host: "canva.com",
          message: "canva.com blocks automated readers, so we couldn't read it.",
          offerAi: true,
        }}
        choice="ai"
        onChoice={noop}
        onContinue={noop}
      />,
    );
    expect(html).toContain("canva.com blocks automated readers, so we couldn&#x27;t read it.");
    expect(html).toContain("Let AI write a summary");
    expect(html).toContain("Suggested");
    expect(html).toContain("Describe it myself");
  });

  it("only asks to check a wrong address", () => {
    const html = renderToStaticMarkup(
      <SiteFallback
        failure={{ host: "acme.cmo", message: "Couldn't find acme.cmo. Check the address.", offerAi: false }}
        choice="ai"
        onChoice={noop}
        onContinue={noop}
      />,
    );
    expect(html).toContain("Check the address.");
    expect(html).not.toContain("Let AI write a summary");
  });
});

describe("the AI summary", () => {
  it("says it is looking", () => {
    expect(
      renderToStaticMarkup(<AiSummary state={{ phase: "looking", host: "canva.com" }} onChange={noop} />),
    ).toContain("Looking up canva.com…");
  });

  it("shows editable fields, who wrote them, the sources and the hint", () => {
    const html = renderToStaticMarkup(
      <AiSummary
        state={{
          phase: "ready",
          host: "canva.com",
          summary: {
            name: "Canva",
            summary: "Canva is an online design tool.",
            sources: [{ title: "About Canva", url: "https://www.canva.com/about/" }],
          },
        }}
        onChange={noop}
      />,
    );
    expect(html).toContain("Written by AI from public pages about canva.com");
    expect(html).toContain('value="Canva"');
    expect(html).toContain("Canva is an online design tool.");
    expect(html).toContain('href="https://www.canva.com/about/"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(
      "Check it and change anything that&#x27;s wrong. Only what&#x27;s written here can end up in the film.",
    );
  });
});

describe("choosing the look", () => {
  it("offers the three choices", () => {
    const html = renderToStaticMarkup(<LookChoice look={null} kitColors={kitColors} onChange={noop} />);
    expect(html).toContain("Upload the logo and pick colours");
    expect(html).toContain("Use my brand kit");
    expect(html).toContain("No logo");
  });

  it("shows four colour fields, from the kit, once upload is chosen", () => {
    const html = renderToStaticMarkup(
      <LookChoice
        look={{ kind: "upload", logoKey: null, logoUrl: null, colors: kitColors }}
        kitColors={kitColors}
        onChange={noop}
      />,
    );
    for (const label of ["Accent", "Second accent", "Background", "Text"]) expect(html).toContain(label);
    expect(html).toContain("#ff6900");
    expect(html).toContain("For this video only. Your brand kit isn&#x27;t changed.");
  });
});
