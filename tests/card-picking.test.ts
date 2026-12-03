import { describe, expect, it } from "vitest";
import { anchoredBoxes, elementAt, newCardImage, newCardText, type CardElement } from "@veyso/core";

/**
 * Clicking a card in the preview should select what is under the pointer.
 *
 * Until this existed the only way to select an element was to find it in the
 * panel's list, which meant the canvas — the place the element actually is —
 * was the one place you could not pick it from.
 */
const at = (element: CardElement, dx = 0.5, dy = 0.5) => {
  const box = anchoredBoxes([element])[0];
  return { x: box.x + box.width * dx, y: box.y + box.height * dy };
};

describe("picking an element off the card", () => {
  it("finds the element under the point", () => {
    const title = { ...newCardText("Title", "title"), anchor: "top-center" as const };
    const sub = { ...newCardText("Subtitle", "subtitle"), anchor: "bottom-center" as const };
    const elements = [title, sub];

    expect(elementAt(elements, at(sub))?.id).toBe(sub.id);
    expect(elementAt(elements, at(title))?.id).toBe(title.id);
  });

  it("finds nothing in the empty part of the card", () => {
    const title = { ...newCardText("Title", "title"), anchor: "top-center" as const };
    expect(elementAt([title], { x: 0.01, y: 0.99 })).toBeNull();
  });

  it("picks the one drawn on top when two overlap", () => {
    // Elements are painted in array order with no z-index, so the last one
    // drawn is the one a click lands on.
    const under = { ...newCardImage(), anchor: "free" as const, x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
    const over = { ...newCardImage(), anchor: "free" as const, x: 0.2, y: 0.2, width: 0.2, height: 0.2 };

    expect(elementAt([under, over], { x: 0.3, y: 0.3 })?.id).toBe(over.id);
    expect(elementAt([under, over], { x: 0.7, y: 0.7 })?.id).toBe(under.id);
  });

  it("resolves the box the way the renderer does, so stacked anchors are hit where they are drawn", () => {
    // Two elements on the same anchor are stacked by `anchoredBoxes`, not left
    // on top of each other — a hit test using the raw element would pick the
    // wrong one, or pick at a point where nothing is drawn.
    const first = { ...newCardText("One", "title"), anchor: "middle-center" as const };
    const second = { ...newCardText("Two", "subtitle"), anchor: "middle-center" as const };
    const boxes = anchoredBoxes([first, second]);

    expect(boxes[0].y).not.toBe(boxes[1].y);
    const middleOfSecond = { x: boxes[1].x + boxes[1].width / 2, y: boxes[1].y + boxes[1].height / 2 };
    expect(elementAt([first, second], middleOfSecond)?.id).toBe(second.id);
  });
});
