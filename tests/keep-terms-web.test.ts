import { describe, expect, it } from "vitest";
import { addKeepTerm, removeKeepTerm } from "../apps/web/src/languages/keepTerms.js";

describe("editing the words kept as written", () => {
  it("adds a word once, tidied, whatever its case", () => {
    expect(addKeepTerm(["Zentre AI"], "  Professional   Secrecy Mode ")).toEqual([
      "Zentre AI",
      "Professional Secrecy Mode",
    ]);
    expect(addKeepTerm(["Zentre AI", "Mistral"], "mistral")).toBeNull();
    expect(addKeepTerm(["Zentre AI"], "   ")).toBeNull();
    expect(addKeepTerm([], "x".repeat(80))![0]).toHaveLength(60);
  });

  it("removes a word", () => {
    expect(removeKeepTerm(["Zentre AI", "Mistral", "Claude"], "Mistral")).toEqual(["Zentre AI", "Claude"]);
  });
});
