import { describe, expect, it } from "vitest";
import {
  applyBrandToCard,
  brandLogoElementId,
  defaultBrandKit,
  newCardImage,
  newCardText,
  type BrandKit,
  type CardElement,
} from "@veyso/core";

/**
 * The mark on a title card.
 *
 * The brand kit's preview draws one, so a real card has to carry one — a
 * preview that promises something the render does not do is worse than no
 * preview, because it is believed.
 *
 * The rebuild is the hard part. `applyBrandToCard` runs every time a card is
 * re-dressed, so it has to recognise the element it placed last time: add
 * without that and a second rebuild stacks a second logo on the first.
 */
const card = (elements: CardElement[]) => ({ kind: "card" as const, elements });
const kit = (over: Partial<BrandKit> = {}): BrandKit => ({ ...defaultBrandKit, ...over });

const logos = (result: { elements: CardElement[] }) =>
  result.elements.filter((element) => element.id === brandLogoElementId);

describe("putting the logo on a card", () => {
  it("adds it when the kit has one and wants it shown", () => {
    const result = applyBrandToCard(card([newCardText("Title")]), kit({ logoKey: "brand/logo.png", showLogo: true }));
    expect(logos(result)).toHaveLength(1);
    expect(logos(result)[0]).toMatchObject({ kind: "image", assetKey: "brand/logo.png", fit: "contain" });
  });

  it("adds nothing when there is no logo", () => {
    expect(logos(applyBrandToCard(card([newCardText("Title")]), kit({ showLogo: true })))).toHaveLength(0);
  });

  it("adds nothing when the switch is off", () => {
    const result = applyBrandToCard(card([newCardText("Title")]), kit({ logoKey: "brand/logo.png", showLogo: false }));
    expect(logos(result)).toHaveLength(0);
  });

  it("does not stack copies when a card is re-dressed", () => {
    // The failure this element's fixed id exists to prevent. Cards are rebuilt
    // whenever the analysis re-runs, and a logo added afresh each time would
    // pile up invisibly — three rebuilds, three overlapping marks.
    const brand = kit({ logoKey: "brand/logo.png", showLogo: true });
    let result = applyBrandToCard(card([newCardText("Title")]), brand);
    for (let round = 0; round < 3; round += 1) result = applyBrandToCard(result, brand);
    expect(logos(result)).toHaveLength(1);
  });

  it("takes the logo away again when the switch is turned off", () => {
    // Kept in step, not added once. A card dressed while the switch was on
    // must lose the mark when it is turned off, or the setting only works for
    // cards made afterwards.
    const on = applyBrandToCard(card([newCardText("Title")]), kit({ logoKey: "brand/logo.png", showLogo: true }));
    const off = applyBrandToCard(on, kit({ logoKey: "brand/logo.png", showLogo: false }));
    expect(logos(off)).toHaveLength(0);
  });

  it("follows a logo that changed", () => {
    const first = applyBrandToCard(card([newCardText("Title")]), kit({ logoKey: "brand/old.png", showLogo: true }));
    const second = applyBrandToCard(first, kit({ logoKey: "brand/new.png", showLogo: true }));
    expect(logos(second)).toHaveLength(1);
    expect(logos(second)[0]).toMatchObject({ assetKey: "brand/new.png" });
  });

  it("leaves an image somebody placed themselves alone", () => {
    // Only the element this function owns is managed. A screenshot or a
    // headshot on a card is not ours to remove.
    const theirs = { ...newCardImage(), assetKey: "uploads/photo.png" };
    const result = applyBrandToCard(card([theirs, newCardText("Title")]), kit({ logoKey: "brand/logo.png" }));
    expect(result.elements.some((element) => element.id === theirs.id)).toBe(true);
    expect(logos(result)).toHaveLength(1);
  });

  it("still styles the text it always did", () => {
    const result = applyBrandToCard(card([newCardText("Title")]), kit({ logoKey: "brand/logo.png" }));
    const text = result.elements.find((element) => element.kind === "text");
    expect(text).toBeDefined();
    expect((text as { style?: { color?: string } }).style?.color).toBe(defaultBrandKit.colors.text);
  });
});
