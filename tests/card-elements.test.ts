import { describe, expect, it } from "vitest";
import {
  anchoredBox,
  bookendContentSchema,
  cardAnchors,
  cardLabel,
  cardMargin,
  newCardText,
  type CardTextElement,
} from "@veyso/core";

/**
 * A card was a title and a subtitle in a fixed stack. It is now any number of
 * text elements the user places, and the whole of that change has to be
 * invisible to a card that already exists: these hold the migration honest, and
 * hold the anchor to the promise that makes it an anchor rather than a nudge.
 */
const parse = (input: unknown) => bookendContentSchema.parse(input);

const stored = {
  kind: "card",
  title: "Connecting Discord",
  subtitle: "in ninety seconds",
  titleStyle: { fontSize: 88, bold: true },
  subtitleStyle: { color: "#94a3b8" },
  align: "center",
};

describe("a card written before elements existed", () => {
  it("reads as one element per line it actually had", () => {
    const card = parse(stored);
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements.map((element) => element.text)).toEqual(["Connecting Discord", "in ninety seconds"]);
  });

  it("carries the styles that were set on those lines", () => {
    const card = parse(stored);
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements[0].style?.fontSize).toBe(88);
    expect(card.elements[0].style?.bold).toBe(true);
    expect(card.elements[1].style?.color).toBe("#94a3b8");
  });

  it("keeps the weights each line was drawn at, which are not the same", () => {
    const card = parse(stored);
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements[0].role).toBe("title");
    expect(card.elements[1].role).toBe("subtitle");
  });

  it("leaves both lines on the card, in the order they were stacked", () => {
    const card = parse(stored);
    if (card.kind !== "card") throw new Error("expected a card");
    const [title, subtitle] = card.elements;
    expect(title.y).toBeGreaterThan(0);
    expect(subtitle.y).toBeGreaterThan(title.y);
    expect(subtitle.y + subtitle.height).toBeLessThan(1);
  });

  it("stays where the old layout put it — free, not snapped to a corner", () => {
    const card = parse(stored);
    if (card.kind !== "card") throw new Error("expected a card");
    for (const element of card.elements) expect(element.anchor).toBe("free");
  });

  it("keeps a left-aligned card left-aligned", () => {
    const card = parse({ ...stored, align: "left" });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements.every((element) => element.align === "left")).toBe(true);
  });

  it("centres a single title rather than leaving a gap for the missing subtitle", () => {
    const card = parse({ kind: "card", title: "Only this" });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements).toHaveLength(1);
    const [only] = card.elements;
    expect(only.y + only.height / 2).toBeCloseTo(0.5, 2);
  });

  it("reads an empty card as an empty card", () => {
    const card = parse({ kind: "card", title: "" });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements).toEqual([]);
  });

  it("is left alone once it has elements of its own", () => {
    const element = newCardText("Placed by hand");
    const card = parse({ kind: "card", title: "stale", elements: [element] });
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements.map((one) => one.text)).toEqual(["Placed by hand"]);
  });
});

describe("cardLabel", () => {
  it("names a card by its first line, which is what the timeline shows", () => {
    expect(cardLabel(parse(stored))).toBe("Connecting Discord");
  });

  it("has nothing to say about a card with no words on it", () => {
    expect(cardLabel(parse({ kind: "card", title: "" }))).toBe("");
  });
});

const element = (patch: Partial<CardTextElement>): CardTextElement => ({
  ...newCardText("Anywhere"),
  ...patch,
});

describe("anchoredBox", () => {
  it("puts every named point where it says it does", () => {
    const box = (anchor: CardTextElement["anchor"]) => anchoredBox(element({ anchor, width: 0.4, height: 0.2 }));

    expect(box("top-left").x).toBeCloseTo(cardMargin, 5);
    expect(box("top-left").y).toBeCloseTo(cardMargin, 5);
    expect(box("bottom-right").x + 0.4).toBeCloseTo(1 - cardMargin, 5);
    expect(box("bottom-right").y + 0.2).toBeCloseTo(1 - cardMargin, 5);
    expect(box("middle-center").x + 0.2).toBeCloseTo(0.5, 5);
    expect(box("middle-center").y + 0.1).toBeCloseTo(0.5, 5);
    expect(box("top-center").y).toBeCloseTo(cardMargin, 5);
    expect(box("bottom-left").x).toBeCloseTo(cardMargin, 5);
  });

  it("is an anchor, not a nudge: the edge holds when the box resizes", () => {
    // This is the whole difference from a snap. A right-anchored line that got
    // longer used to walk off the card; now it grows the other way.
    const narrow = anchoredBox(element({ anchor: "middle-right", width: 0.2 }));
    const wide = anchoredBox(element({ anchor: "middle-right", width: 0.6 }));
    expect(narrow.x + narrow.width).toBeCloseTo(wide.x + wide.width, 5);
    expect(wide.x).toBeLessThan(narrow.x);
  });

  it("leaves a dragged element exactly where it was dropped", () => {
    const dragged = element({ anchor: "free", x: 0.13, y: 0.71, width: 0.3, height: 0.1 });
    expect(anchoredBox(dragged)).toEqual({ x: 0.13, y: 0.71, width: 0.3, height: 0.1 });
  });

  it("keeps every anchored box inside the card", () => {
    for (const anchor of cardAnchors) {
      const box = anchoredBox(element({ anchor, width: 0.5, height: 0.3 }));
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1);
      expect(box.y + box.height).toBeLessThanOrEqual(1);
    }
  });
});

describe("newCardText", () => {
  it("gives every element its own id", () => {
    expect(newCardText("a").id).not.toBe(newCardText("a").id);
  });

  it("starts in the middle of the card, which is where an insert should land", () => {
    expect(newCardText("a").anchor).toBe("middle-center");
  });
});
