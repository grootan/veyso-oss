import { describe, expect, it, vi } from "vitest";
import { buildTranslationPrompt, languageByCode, lineBudget, measureLine } from "@veyso/core";
import { TRANSLATION_MODEL, translateLinesWith, translateWith } from "@veyso/providers";

const lang = (c: string) => languageByCode(c)!;
const lines = [
  { id: "a", english: "Acme gets you paid.", seconds: 4 },
  { id: "b", english: "Send invoices in one click.", seconds: 5 },
];
const answering = (text: string, stop = "end_turn") =>
  ({
    messages: {
      stream: () => ({
        finalMessage: async () => ({
          content: [{ type: "text", text }],
          stop_reason: stop,
          usage: { input_tokens: 500, output_tokens: 80 },
        }),
      }),
    },
  }) as unknown as Parameters<typeof translateLinesWith>[0];
const run = (client: Parameters<typeof translateLinesWith>[0], language = "de", onUsage?: () => void, l = lines) =>
  translateLinesWith(client, { language: lang(language), productName: "Acme", keepAsIs: [], lines: l, onUsage });
const reply = (ls: { id: string; text: string }[]) => JSON.stringify({ lines: ls });

describe("translating a script line by line", () => {
  it("returns the lines in order and reports usage", async () => {
    const onUsage = vi.fn();
    const out = await run(
      answering(
        reply([
          { id: "a", text: "Acme bringt Geld." },
          { id: "b", text: "Eine Rechnung." },
        ]),
      ),
      "de",
      onUsage,
    );
    expect(out.map((l) => l.id)).toEqual(["a", "b"]);
    expect(onUsage).toHaveBeenCalledWith({ model: TRANSLATION_MODEL, inputTokens: 500, outputTokens: 80 });
  });

  it("reports usage even when the answer is bad", async () => {
    const onUsage = vi.fn();
    await expect(run(answering("nope"), "de", onUsage)).rejects.toThrow("could not be read");
    expect(onUsage).toHaveBeenCalledTimes(1);
  });

  it("refuses a refusal", async () => {
    await expect(run(answering("", "refusal"))).rejects.toThrow("declined to translate");
  });

  it("refuses missing, extra or reordered ids", async () => {
    const a = { id: "a", text: "x" };
    const b = { id: "b", text: "y" };
    for (const bad of [[a], [a, b, { id: "c", text: "z" }], [b, a], [a, { id: "zz", text: "y" }]]) {
      await expect(run(answering(reply(bad)))).rejects.toThrow("did not keep every line");
    }
  });

  it("keeps an Arabic line intact", async () => {
    const text = "أكمي تساعدك على الدفع.";
    const out = await run(
      answering(
        reply([
          { id: "a", text },
          { id: "b", text },
        ]),
      ),
      "ar",
    );
    expect(out[0]!.text).toBe(text);
  });

  it("puts each id, its budget and the product name in the prompt", () => {
    const p = buildTranslationPrompt({ language: lang("de"), productName: "Acme", keepAsIs: ["Pro"], lines });
    expect(p).toContain("[a]");
    expect(p).toContain("[b]");
    expect(p).toContain(`at most ${lineBudget(4, lang("de"))} words`);
    expect(p).toContain("Acme");
    expect(p).toContain("--- BEGIN LINES ---");
  });

  const one = (text: string, code: string) =>
    run(
      answering(
        reply([
          { id: "a", text },
          { id: "b", text: "Kurz." },
        ]),
      ),
      code,
    ).then((o) => o[0]!.text);
  const words = (n: number) => Array(n).fill("wort").join(" ");

  it("trims an over-budget German line at a late sentence end", async () => {
    const budget = lineBudget(4, lang("de"));
    const first = `${words(budget - 1)}.`;
    const out = await one(`${first} ${words(5)}`, "de");
    expect(out).toBe(first);
    expect(measureLine(out, lang("de"))).toBeLessThanOrEqual(budget);
  });

  it("does not take an early sentence mark", async () => {
    const budget = lineBudget(4, lang("de"));
    const long = `Ja. ${words(budget + 5)}`;
    expect(await one(long, "de")).toBe(long);
  });

  it("leaves a long line with no mark whole", async () => {
    const long = words(lineBudget(4, lang("de")) + 6);
    expect(await one(long, "de")).toBe(long);
  });

  it("does not treat a decimal point as a sentence end", async () => {
    const budget = lineBudget(4, lang("de"));
    const long = `${words(budget - 2)} 3.5 ${words(6)}`;
    expect(await one(long, "de")).toBe(long);
  });

  it("cuts a long Japanese line at a late full-width mark, else leaves it", async () => {
    const budget = lineBudget(4, lang("ja"));
    const first = `${"あ".repeat(budget - 1)}。`;
    expect(await one(`${first}${"い".repeat(10)}`, "ja")).toBe(first);
    const bare = "あ".repeat(budget + 20);
    expect(await one(bare, "ja")).toBe(bare);
  });

  it("calls a max_tokens answer unreadable", async () => {
    await expect(run(answering('{"lines":[{"id":"a","te', "max_tokens"))).rejects.toThrow("could not be read");
  });
});

describe("on-screen text in the same call", () => {
  const de = lang("de");
  const texts = [
    { id: "head:t1", kind: "card" as const, english: "How to use Acme", limit: 20 },
    { id: "callout:f1", kind: "callout" as const, english: "Click New invoice", limit: 23 },
  ];
  it("sends the texts fenced with their limits, and the product name to keep", () => {
    const prompt = buildTranslationPrompt({ language: de, productName: "Acme", keepAsIs: ["Acme"], lines: [], texts });
    expect(prompt).toContain("--- BEGIN SCREEN TEXT ---");
    expect(prompt).toContain('[head:t1] (at most 20 characters) "How to use Acme"');
    expect(prompt).toContain("--- END SCREEN TEXT ---");
  });
  it("returns one text per id, keeps an over-limit text whole and flags it", async () => {
    const client = answering(
      JSON.stringify({
        lines: [],
        texts: [
          { id: "head:t1", text: "So verwenden Sie Acme ganz einfach und schnell" },
          { id: "callout:f1", text: "Neue Rechnung klicken" },
        ],
      }),
    );
    const out = await translateWith(client, {
      language: de,
      productName: "Acme",
      keepAsIs: ["Acme"],
      lines: [],
      texts,
    });
    expect(out.texts).toEqual([
      { id: "head:t1", text: "So verwenden Sie Acme ganz einfach und schnell", runsLong: true },
      { id: "callout:f1", text: "Neue Rechnung klicken", runsLong: false },
    ]);
  });
  it("refuses an answer that loses or reorders a text", async () => {
    const bad = [
      [{ id: "callout:f1", text: "x" }],
      [
        { id: "callout:f1", text: "x" },
        { id: "head:t1", text: "y" },
      ],
      [
        { id: "head:t1", text: "x" },
        { id: "callout:f1", text: "   " },
      ],
    ];
    for (const answer of bad) {
      await expect(
        translateWith(answering(JSON.stringify({ lines: [], texts: answer })), {
          language: de,
          productName: "Acme",
          keepAsIs: [],
          lines: [],
          texts,
        }),
      ).rejects.toThrow(/did not keep every/);
    }
  });
  it("asks for no texts when there are none, as before", () => {
    const prompt = buildTranslationPrompt({ language: de, productName: "Acme", keepAsIs: [], lines: [] });
    expect(prompt).not.toContain("SCREEN TEXT");
  });
});
