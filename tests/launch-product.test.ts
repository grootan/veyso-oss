import { describe, expect, it } from "vitest";
import {
  buildLaunchPagePrompt,
  launchJobPayloadSchema,
  launchProductFor,
  launchTemplates,
  minUsefulPageTextChars,
} from "@veyso/core";

const wordmark = { kind: "wordmark", text: "Acme", family: "Inter", matched: true, wanted: null } as const;

describe("a described launch film", () => {
  it("is a valid job with no website", () => {
    // Every "Describe it myself" job used to fail here: website was required non-empty.
    const parsed = launchJobPayloadSchema.safeParse({ website: "", name: "Acme", pageText: "x", logo: wordmark });
    expect(parsed.success).toBe(true);
  });

  it("defaults a job queued before pageSource existed to a site", () => {
    const parsed = launchJobPayloadSchema.parse({ website: "https://a.co", name: "A", logo: wordmark });
    expect(parsed.pageSource).toBe("site");
  });

  it("reads a legacy job with no website and no pageSource as described", () => {
    // Described jobs written before pageSource existed have website "" and nothing else to say so.
    const pageText = "Acme pays your invoices on arrival.";
    const parsed = launchJobPayloadSchema.parse({ website: "", name: "Acme", pageText, logo: wordmark });
    expect(parsed.pageSource).toBe("described");
    expect(launchProductFor(parsed)).toEqual({ name: "Acme", url: "", description: pageText });
  });

  it("still reads a legacy job that has a website as a site", () => {
    const parsed = launchJobPayloadSchema.parse({ website: "https://a.co", name: "A", pageText: "x", logo: wordmark });
    expect(parsed.pageSource).toBe("site");
  });

  it("hands a short described brief to the prompt as its description", () => {
    const brief = "Acme pays your invoices on arrival.";
    expect(brief.length).toBeLessThan(minUsefulPageTextChars);
    const product = launchProductFor({ name: "Acme", website: "", pageText: brief, pageSource: "described" });
    expect(product).toEqual({ name: "Acme", url: "", description: brief });
  });

  it("still drops a scraped page under the floor", () => {
    const product = launchProductFor({
      name: "Acme",
      website: "https://acme.com",
      pageText: "Loading…",
      pageSource: "site",
    });
    expect(product.pageText).toBeUndefined();
    expect(product.description).toBeUndefined();
  });

  it("keeps a usable scraped page as page text", () => {
    const page = "Acme pays invoices. ".repeat(20);
    const product = launchProductFor({ name: "Acme", website: "https://acme.com", pageText: page, pageSource: "site" });
    expect(product.pageText).toBe(page);
  });

  it("leaves out the reference line when there is no website", () => {
    const prompt = buildLaunchPagePrompt({
      product: { name: "Acme", url: "", description: "Acme pays your invoices on arrival." },
      template: launchTemplates[0]!,
      logo: wordmark,
      fonts: [],
    });
    expect(prompt).toContain("Topic: Acme — Acme pays your invoices on arrival.");
    expect(prompt).not.toContain("Reference for messaging");
  });

  it("keeps the reference line when there is one", () => {
    const prompt = buildLaunchPagePrompt({
      product: { name: "Acme", url: "https://acme.com", description: "Acme pays your invoices on arrival." },
      template: launchTemplates[0]!,
      logo: wordmark,
      fonts: [],
    });
    expect(prompt).toContain("Reference for messaging: https://acme.com");
  });
});
