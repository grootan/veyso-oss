import { describe, expect, it } from "vitest";
import {
  anchoredBoxes,
  applyCardPreset,
  bookendSceneSchema,
  cardPresets,
  defaultBackground,
  findCardPreset,
  newCardText,
} from "@veyso/core";

const scene = (patch: Record<string, unknown> = {}) => ({
  id: "s1",
  type: "head",
  enabled: true,
  duration: 4,
  content: { kind: "card", title: "A title", subtitle: "and a subtitle" },
  script: "",
  ...patch,
});

const parse = (input: unknown) => bookendSceneSchema.parse(input);

/**
 * `entrance` was a card-wide control that elements inherited. Presets write
 * motion onto every element directly, so the inherited default has nothing left
 * to do — but every stored card relies on it, and dropping the field without
 * moving what it described would leave them all standing still.
 */
describe("retiring the card-wide entrance", () => {
  it("is gone from a parsed scene", () => {
    expect("entrance" in parse(scene())).toBe(false);
  });

  it("writes what it described onto each element instead", () => {
    const card = parse(scene({ entrance: "fade" })).content;
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements).toHaveLength(2);
    for (const element of card.elements) expect(element.motion.entry.type).toBe("fade");
  });

  it("keeps a still card still", () => {
    const card = parse(scene({ entrance: "none" })).content;
    if (card.kind !== "card") throw new Error("expected a card");
    for (const element of card.elements) expect(element.motion.entry.type).toBe("none");
  });

  it("settles a card that never said, which is what it did before", () => {
    const card = parse(scene()).content;
    if (card.kind !== "card") throw new Error("expected a card");
    for (const element of card.elements) expect(element.motion.entry.type).toBe("rise");
  });

  it("leaves an element that already has motion of its own alone", () => {
    const element = { ...newCardText("Mine"), motion: { delay: 0.4, entry: { type: "slide" }, exit: {} } };
    const card = parse(scene({ entrance: "fade", content: { kind: "card", elements: [element] } })).content;
    if (card.kind !== "card") throw new Error("expected a card");
    expect(card.elements[0].motion.entry.type).toBe("slide");
    expect(card.elements[0].motion.delay).toBe(0.4);
  });

  it("gives every element motion, so nothing has to inherit anything", () => {
    const card = parse(scene()).content;
    if (card.kind !== "card") throw new Error("expected a card");
    for (const element of card.elements) expect(element.motion).toBeDefined();
  });
});

describe("card presets", () => {
  it("offers a real choice, each with its own id", () => {
    expect(cardPresets.length).toBeGreaterThanOrEqual(6);
    expect(new Set(cardPresets.map((preset) => preset.id)).size).toBe(cardPresets.length);
  });

  it("staggers its elements rather than moving them as one block", () => {
    for (const preset of cardPresets) {
      const delays = preset.roles.map((role) => role.motion.delay);
      expect(new Set(delays).size).toBeGreaterThan(1);
    }
  });

  const threeLines = () => ({
    ...cardOf(),
    elements: [...cardOf().elements, newCardText("A third line", "subtitle")],
  });

  const cardOf = () => {
    const parsed = parse(scene()).content;
    if (parsed.kind !== "card") throw new Error("expected a card");
    return parsed;
  };
  const card = cardOf;

  it("never touches the words", () => {
    const before = card().elements.map((element) => (element.kind === "text" ? element.text : ""));
    for (const preset of cardPresets) {
      const after = applyCardPreset(card(), preset.id);
      expect(after.elements.map((element) => (element.kind === "text" ? element.text : ""))).toEqual(before);
    }
  });

  it("re-dresses everything else", () => {
    const plain = card();
    const dressed = applyCardPreset(plain, "lower-third");
    expect(dressed.elements[0].anchor).not.toBe(plain.elements[0].anchor);
    expect(dressed.background).not.toEqual(defaultBackground);
  });

  it("records which preset the card came from", () => {
    expect(applyCardPreset(card(), "centre").preset).toEqual({ id: "centre" });
  });

  it("keeps the name once the card has been edited by hand", () => {
    const dressed = applyCardPreset(card(), "centre");
    const edited = { ...dressed, preset: { id: "centre", edited: true } };
    expect(findCardPreset(edited.preset?.id)?.label).toBeTruthy();
  });

  it("never stacks two elements on top of each other", () => {
    // An anchor puts a box at a named point, so two elements sharing a point
    // land in the same place — which is a card with its subtitle printed
    // through its title. Anchored elements have to stack around their point.
    for (const preset of cardPresets) {
      const dressed = applyCardPreset(threeLines(), preset.id);
      const boxes = anchoredBoxes(dressed.elements);
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i];
          const b = boxes[j];
          const overlaps = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
          expect(overlaps, `${preset.id}: elements ${i} and ${j} overlap`).toBe(false);
        }
      }
    }
  });

  it("keeps every element on the card", () => {
    for (const preset of cardPresets) {
      for (const box of anchoredBoxes(applyCardPreset(threeLines(), preset.id).elements)) {
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(1);
      }
    }
  });

  it("leaves a card alone when asked for a preset that does not exist", () => {
    const plain = card();
    expect(applyCardPreset(plain, "no-such-preset")).toEqual(plain);
  });

  it("dresses a card with more elements than the preset names", () => {
    const many = { ...card(), elements: [...card().elements, newCardText("A third line", "subtitle")] };
    const dressed = applyCardPreset(many, "stacked");
    expect(dressed.elements).toHaveLength(3);
    for (const element of dressed.elements) expect(element.motion).toBeDefined();
  });
});
