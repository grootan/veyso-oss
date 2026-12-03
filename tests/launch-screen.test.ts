import { describe, expect, it } from "vitest";
import {
  briefTextSlots,
  detectKeepTerms,
  keepTermsFor,
  launchBriefSchema,
  launchFps,
  withBriefTexts,
} from "@veyso/core";
import { briefSectionsFor, pageWords } from "../apps/worker/src/launch-picture.js";

describe("the words in a template film's brief", () => {
  const brief = launchBriefSchema.parse({
    style: "neon",
    product: { name: "Zentre AI", tagline: "Private AI for confidential work", url: "zentre.ai" },
    hook: [{ text: "Your team wants AI.", accent: "AI" }],
    problem: [{ text: "Client files" }, { text: "Private research" }, { text: "Unapproved tools" }],
    turn: { text: "Bring AI in safely" },
    steps: [
      { label: "Choose", caption: "Pick your models" },
      { label: "Control", caption: "Set roles" },
      { label: "Work", caption: "Research and write" },
    ],
    proof: [{ stat: "EU", label: "Hosted in the EU" }, { label: "GDPR compliant" }, { label: "AI Act ready" }],
    close: "Start your free trial",
  });

  it("lists every line but the product's name and address", () => {
    const ids = briefTextSlots(brief).map((slot) => slot.id);
    expect(ids).toContain("brief:hook.0");
    expect(ids).toContain("brief:proof.0.stat");
    expect(ids).not.toContain("brief:product.name");
    expect(briefTextSlots(brief).some((slot) => slot.english === "Zentre AI")).toBe(false);
  });

  it("puts translations in, drops an accent the translation no longer has, keeps the name", () => {
    const out = withBriefTexts(
      brief,
      new Map([
        ["brief:hook.0", "Ihr Team will KI."],
        ["brief:close", "Jetzt kostenlos testen"],
      ]),
    );
    expect(out.hook[0]).toEqual({ text: "Ihr Team will KI." });
    expect(out.close).toBe("Jetzt kostenlos testen");
    expect(out.product.name).toBe("Zentre AI");
    expect(out.turn).toEqual(brief.turn);
    expect(launchBriefSchema.safeParse(out).success).toBe(true);
  });
});

describe("a page's words for the frame script", () => {
  it("gives every text read off the screen its translation, a kept or missing one as itself", () => {
    const texts = new Map([
      ["page:0", "Vertrauliche Akten"],
      ["page:1", "Zentre AI"],
    ]);
    const seen = [
      { text: "Confidential files", typed: true },
      { text: "Zentre AI", typed: false },
      { text: "Start now", typed: false },
    ];
    expect(pageWords(seen, texts)).toEqual([
      ["Confidential files", "Vertrauliche Akten", true],
      ["Zentre AI", "Zentre AI", false],
      ["Start now", "Start now", false],
    ]);
  });
});

describe("the words kept as written", () => {
  const script =
    "Your team wants AI. Your data can't take the risk. Zentre AI. Choose your models. Mistral, Claude, ChatGPT and Gemini, in one connected workspace. Hosted in the EU. GDPR compliant. Built with the AI Act in mind.";

  it("finds the product, the names, the acronyms and a law's name, in order, once each", () => {
    expect(detectKeepTerms(script, "Zentre AI")).toEqual([
      "Zentre AI",
      "Mistral",
      "Claude",
      "ChatGPT",
      "Gemini",
      "EU",
      "GDPR",
      "AI Act",
    ]);
  });

  it("translates days, months and places; keeps lower-case brands and addresses; a colon starts a sentence", () => {
    const found = detectKeepTerms(
      "Every Monday in Europe, finance teams wait. Two steps: First, connect your iPhone. Then visit acme.com and open Slack.",
      "Acme",
    );
    expect(found).toEqual(["Acme", "iPhone", "acme.com", "Slack"]);
  });

  it("keeps a name that starts the words after a colon or a dash, not an ordinary word", () => {
    expect(
      detectKeepTerms(
        "Payments are simple: Stripe handles them. Your files — Dropbox keeps them. Meet the pair: Sarah Chen and Tom. Works with Stripe and Dropbox.",
        "Zentre",
      ),
    ).toEqual(["Zentre", "Stripe", "Dropbox", "Sarah Chen", "Tom"]);
    expect(detectKeepTerms("Two steps: Upload your files. Then — Drag them here.", "Zentre")).toEqual(["Zentre"]);
  });

  it("drops a whole word of the product's name, not a piece of another word", () => {
    expect(detectKeepTerms("Zentre AI works with Zen and AI Act.", "Zentre AI")).toEqual([
      "Zentre AI",
      "Zen",
      "AI Act",
    ]);
  });

  it("uses the customer's list when there is one, always with the product's name", () => {
    expect(keepTermsFor(["Mistral"], script, "Zentre AI")).toEqual(["Zentre AI", "Mistral"]);
    expect(keepTermsFor([], script, "Zentre AI")).toEqual(["Zentre AI"]);
    expect(keepTermsFor(null, script, "Zentre AI")).toContain("GDPR");
  });
});

describe("a brief film's sections in another language", () => {
  const timeline = {
    sentences: [],
    sections: [
      { start: 0, end: 5 },
      { start: 6, end: 14 },
      { start: 15, end: 22 },
      { start: 23, end: 35 },
      { start: 36, end: 44 },
      { start: 45, end: 52 },
    ],
    voiceEnd: 52,
  };

  it("are placed by the English voice when its job kept a timeline", () => {
    const sections = briefSectionsFor({ narration: { script: "x", timeline } }, 54);
    expect(sections?.map((one) => one.key)).toEqual(["hook", "problem", "turn", "steps", "proof", "close"]);
    expect(sections?.[1]?.from).toBe(6 * launchFps);
    const last = sections!.at(-1)!;
    expect(last.from + last.durationInFrames).toBe(54 * launchFps);
  });

  it("are the brief's own when there is no timeline, or it has no sections", () => {
    expect(briefSectionsFor({ narration: { script: "x" } }, 50)).toBeUndefined();
    expect(briefSectionsFor(null, 50)).toBeUndefined();
    expect(briefSectionsFor({ narration: { timeline: { ...timeline, sections: null } } }, 50)).toBeUndefined();
  });
});
