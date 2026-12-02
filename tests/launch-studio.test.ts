import { describe, expect, it } from "vitest";
import { chatTurns, scriptParts, wordCount } from "../apps/web/src/launch/studio.js";

/** How the API derives a source: tests name it only when the request alone would mislead. */
const sourceOf = (number: number, request: string) =>
  request === "Tried again" ? "retry" : number === 1 ? "first" : request === "Your script edits" ? "script" : "chat";

const version = (
  number: number,
  request: string,
  summary: string | null,
  status = "ready",
  over: { source?: string; error?: string | null } = {},
) =>
  ({
    id: `v${number}`,
    number,
    status,
    request,
    source: over.source ?? sourceOf(number, request),
    summary,
    error: over.error ?? null,
    durationSeconds: 70,
    videoUrl: null,
    downloadUrl: null,
    thumbnailUrl: null,
    createdAt: "2026-10-13T10:00:00Z",
  }) as Parameters<typeof chatTurns>[0][number];

describe("the studio's chat history", () => {
  it("reads oldest first: each request, then what changed", () => {
    const turns = chatTurns([
      version(3, "Shorter close", "The close is now the URL."),
      version(2, "Make it darker", "Darker now."),
      version(1, "First version", null),
    ]);
    expect(turns.map((turn) => [turn.role, turn.version])).toEqual([
      ["event", 1],
      ["customer", 2],
      ["veyso", 2],
      ["customer", 3],
      ["veyso", 3],
    ]);
  });

  it("shows a script edit as an event, not as something the customer typed", () => {
    const turns = chatTurns([version(2, "Your script edits", null)]);
    expect(turns).toEqual([expect.objectContaining({ role: "event", version: 2 })]);
  });

  it("marks the turns of a removed version", () => {
    const turns = chatTurns([version(2, "Make it darker", "Darker now.", "removed")]);
    expect(turns.every((turn) => turn.removed)).toBe(true);
  });

  it("leaves out a failed version's reply but keeps the request", () => {
    const turns = chatTurns([version(2, "Make it darker", null, "failed")]);
    expect(turns.map((turn) => turn.role)).toEqual(["customer"]);
  });
});

describe("the studio's chat history, when things fail", () => {
  it("marks a failed script edit, so the page can say so", () => {
    const turns = chatTurns([version(2, "Your script edits", null, "failed")]);
    expect(turns).toEqual([expect.objectContaining({ role: "event", version: 2, failed: true })]);
  });

  it("shows a first film tried again as an event", () => {
    const turns = chatTurns([version(2, "Tried again", null), version(1, "First version", null, "failed")]);
    expect(turns.map((turn) => [turn.role, turn.version, turn.failed ?? false])).toEqual([
      ["event", 1, true],
      ["event", 2, false],
    ]);
  });
});

describe("the studio's chat history, by source rather than words", () => {
  it("shows a chat message that happens to read like an event as the customer's", () => {
    // Somebody typing "Tried again" into the chat asked for a change; the
    // words do not make it an event.
    const turns = chatTurns([version(2, "Tried again", "Done.", "ready", { source: "chat" })]);
    expect(turns.map((turn) => turn.role)).toEqual(["customer", "veyso"]);
  });

  it("carries a failed version's reason to its turn", () => {
    const turns = chatTurns([version(2, "Make it darker", null, "failed", { error: "The model refused." })]);
    expect(turns).toEqual([expect.objectContaining({ role: "customer", failed: true, error: "The model refused." })]);
  });
});

describe("counting words", () => {
  it("counts the way the budget does", () => {
    expect(wordCount("  Acme gets   you paid.  ")).toBe(4);
    expect(wordCount("")).toBe(0);
  });
});

describe("the script's parts", () => {
  it("are counted as its paragraphs", () => {
    expect(scriptParts("a.\n\nb.\n\nc.\n\nd.\n\ne.\n\nf.")).toBe(6);
    expect(scriptParts("a. b. c.")).toBe(1);
    expect(scriptParts("a.\n  \nb.")).toBe(2);
    expect(scriptParts("")).toBe(0);
  });
});
