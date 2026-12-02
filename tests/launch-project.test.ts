import { describe, expect, it } from "vitest";
import { hasUsablePageText, launchJobPayloadSchema, launchStyles, launchTemplates } from "@veyso/core";
import { launchTopicSchema } from "../apps/api/src/routes/brand.js";
import { fallbackStyleFor } from "@veyso/providers";
import { cardDestination, cardPreview } from "../apps/web/src/routes/Dashboard.js";

/**
 * Where a launch video's card goes, and what the job carries.
 *
 * The routing rule is the one that makes the feature safe to ship. A launch
 * video finishes as `completed` like any other project, so the dashboard's old
 * two-way branch — editor when finished, overview otherwise — would have sent
 * the first one straight to an editor opening onto a timeline that does not
 * exist. The marker is not bookkeeping; it is what stops the feature breaking
 * the page it appears on.
 */

const project = (over: Partial<Parameters<typeof cardDestination>[0]> = {}) => ({
  id: "p1",
  kind: "demo" as const,
  status: "completed",
  downloadUrl: null as string | null,
  ...over,
});

describe("where a card goes", () => {
  it("still sends a finished demo to the editor", () => {
    // The existing behaviour, which must not change.
    for (const status of ["ready", "completed"]) {
      expect(cardDestination(project({ status }))).toEqual({ kind: "route", to: "/projects/p1/editor" });
    }
  });

  it("sends an unfinished demo to its overview", () => {
    for (const status of ["draft", "uploaded", "processing", "rendering", "failed"]) {
      expect(cardDestination(project({ status })), status).toEqual({ kind: "route", to: "/projects/p1" });
    }
  });

  it("sends a finished launch video to its own page, not to the file", () => {
    /**
     * It used to download on click, which was wrong twice over: it handed
     * somebody a file they had never watched, and it left nowhere to say which
     * of ten looks it had been made in or to ask for a different one. The
     * download is a button on that page now.
     */
    expect(cardDestination(project({ kind: "launch", downloadUrl: "/assets/launch-p1.mp4" }))).toEqual({
      kind: "route",
      to: "/projects/p1",
    });
  });

  it("never opens the editor for a launch video, at any status", () => {
    // The whole point. `completed` is the dangerous one — it is what the old
    // rule keyed on, and a launch video reaches it like anything else.
    for (const status of ["draft", "processing", "rendering", "ready", "completed", "failed"]) {
      for (const downloadUrl of [null, "/assets/launch-p1.mp4"]) {
        const where = cardDestination(project({ kind: "launch", status, downloadUrl }));
        expect(where.to, `${status} / ${downloadUrl}`).not.toContain("editor");
      }
    }
  });

  it("sends a launch video with no file to its page too", () => {
    // Being made, or made and unusable. The page says which of those it is —
    // a spinner with a named wait, or an explanation and another attempt.
    expect(cardDestination(project({ kind: "launch", status: "processing" }))).toEqual({
      kind: "route",
      to: "/projects/p1",
    });
    expect(cardDestination(project({ kind: "launch", status: "failed" }))).toEqual({
      kind: "route",
      to: "/projects/p1",
    });
  });
});

describe("what the job carries", () => {
  const base = {
    website: "acme.test",
    name: "Acme",
    logo: { kind: "image" as const, dataUri: "data:image/png;base64,AA" },
  };

  it("accepts a page with prose and a page without", () => {
    expect(launchJobPayloadSchema.parse({ ...base, pageText: "Acme pays invoices." }).pageText).toBe(
      "Acme pays invoices.",
    );
    // Absent means a JavaScript shell, and must survive as the empty string —
    // the prompt branches on it to avoid describing a loading spinner.
    expect(launchJobPayloadSchema.parse(base).pageText).toBe("");
  });

  it("takes either kind of mark", () => {
    expect(launchJobPayloadSchema.parse(base).logo.kind).toBe("image");
    const wordmark = launchJobPayloadSchema.parse({
      ...base,
      logo: { kind: "wordmark", text: "Acme", family: "Inter", matched: false, wanted: "Canela" },
    });
    expect(wordmark.logo.kind).toBe("wordmark");
  });

  it("refuses a mark that is neither", () => {
    // The payload crosses a process boundary as JSON; nothing else checks it.
    expect(launchJobPayloadSchema.safeParse({ ...base, logo: { kind: "svg", markup: "<svg/>" } }).success).toBe(false);
    expect(launchJobPayloadSchema.safeParse({ ...base, logo: { kind: "image" } }).success).toBe(false);
  });

  it("insists on the name, but not on a website a described film does not have", () => {
    expect(launchJobPayloadSchema.safeParse({ ...base, name: "" }).success).toBe(false);
    expect(launchJobPayloadSchema.safeParse({ ...base, website: "" }).success).toBe(true);
  });
});

describe("the fallback's look", () => {
  it("keeps the template's own style where a composition exists", () => {
    for (const style of launchStyles) expect(fallbackStyleFor(style)).toBe(style);
  });

  it("stands in for a template that has no composition", () => {
    // Four templates, three compositions — a template is a paragraph of art
    // direction and a composition is code. Studio and Soft are both light and
    // calm, so the substitution is a near miss rather than a different film.
    expect(fallbackStyleFor("studio")).toBe("soft");
  });

  it("answers for every template there is", () => {
    // A template added without a composition must still render something.
    for (const template of launchTemplates) {
      expect(launchStyles, template.id).toContain(fallbackStyleFor(template.id));
    }
  });
});

describe("a topic somebody typed", () => {
  /**
   * The threshold that nearly ate it.
   *
   * `hasUsablePageText` exists to recognise a landing page that is a
   * JavaScript shell — markup with no prose — and below its floor the prompt
   * is told nothing is known about the product. A sentence somebody wrote is
   * not that: it is short because sentences are short. Running it through the
   * scraper's gate produced a film about nothing from a brief that said
   * exactly what the product did.
   */
  it("is shorter than a scraped page is allowed to be", () => {
    const typed = "Acme pays your invoices the day they arrive, so nobody chases suppliers by hand.";
    expect(typed.length).toBeGreaterThanOrEqual(20);
    expect(hasUsablePageText(typed), "a typed topic is below the scraper's floor — that is the point").toBe(false);
  });

  it("still passes the schema that accepts it", () => {
    // 20 characters is the real floor for a typed topic, and it is enforced
    // where the topic arrives rather than by a function meant for scrapes.
    expect(launchTopicSchema.safeParse({ name: "Acme", topic: "x".repeat(20) }).success).toBe(true);
    expect(launchTopicSchema.safeParse({ name: "Acme", topic: "too short" }).success).toBe(false);
    expect(launchTopicSchema.safeParse({ name: "", topic: "x".repeat(40) }).success).toBe(false);
  });
});

describe("what a card shows where its frame goes", () => {
  const card = (over: Partial<Parameters<typeof cardPreview>[0]> = {}) => ({
    kind: "launch" as const,
    status: "completed",
    thumbnailUrl: null as string | null,
    videoUrl: null as string | null,
    ...over,
  });

  it("shows the thumbnail whenever there is one", () => {
    expect(cardPreview(card({ thumbnailUrl: "/assets/t.jpg", videoUrl: "/assets/v.mp4" }))).toEqual({
      kind: "image",
      src: "/assets/t.jpg",
    });
  });

  it("shows a finished launch video itself when it has no thumbnail, not 'creating'", () => {
    // Launch videos finished before thumbnails were taken have none, and said
    // "Creating intro video" for ever.
    expect(cardPreview(card({ videoUrl: "/assets/launch-p1.mp4" }))).toEqual({
      kind: "video",
      src: "/assets/launch-p1.mp4",
    });
  });

  it("says a launch video is being made only while it is", () => {
    for (const status of ["draft", "processing", "uploaded"]) {
      expect(cardPreview(card({ status })), status).toEqual({ kind: "creating" });
    }
    expect(cardPreview(card({ status: "failed" }))).toEqual({ kind: "failed" });
  });

  it("keeps the old message for a demo with no frame", () => {
    expect(cardPreview(card({ kind: "demo" as never, status: "processing" }))).toEqual({ kind: "no-frame" });
  });
});
