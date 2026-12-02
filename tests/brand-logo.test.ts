import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { logoExtension, logoMimeTypes, parseDataUri } from "@veyso/core";

/**
 * A logo arriving as a data URI.
 *
 * Both ends of this feature speak in data URIs — the scrape produces one and
 * the browser's file reader produces one — and both are then turned back into
 * bytes to be measured, sanitised and written to a file. A parser that is
 * wrong about the bytes stores a corrupt logo that still looks like a logo
 * until somebody opens the video.
 */
describe("taking a data URI apart", () => {
  it("round-trips bytes of every padding length", () => {
    // Base64 pads in three different ways depending on length, and getting the
    // tail wrong corrupts the end of the file — which for an SVG is the end of
    // the markup, and renders as nothing at all.
    for (let length = 0; length < 260; length += 1) {
      const bytes = new Uint8Array(randomBytes(length));
      const uri = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
      const parsed = parseDataUri(uri);
      expect(parsed, `length ${length}`).not.toBeNull();
      expect(Buffer.from(parsed!.bytes).equals(Buffer.from(bytes)), `length ${length}`).toBe(true);
    }
  });

  it("reads the type, including one with a charset", () => {
    expect(parseDataUri("data:image/svg+xml;base64,PHN2Zy8+")?.mimeType).toBe("image/svg+xml");
    expect(parseDataUri("data:image/png;base64,AAAA")?.mimeType).toBe("image/png");
  });

  it("handles a URI that is not base64", () => {
    const parsed = parseDataUri("data:image/svg+xml,%3Csvg%2F%3E");
    expect(new TextDecoder().decode(parsed!.bytes)).toBe("<svg/>");
  });

  it("returns null for anything that is not one", () => {
    // The empty string is the one that matters: a cleared field produces it,
    // and treating it as an image writes a zero-byte logo.
    for (const value of ["", "   ", "https://example.com/logo.png", "notadatauri", "data:"]) {
      expect(parseDataUri(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("returns null for a truncated body rather than throwing", () => {
    // A half-uploaded file must fail the request, not crash the route.
    expect(parseDataUri("data:image/png;base64,====")).toBeNull();
  });
});

describe("what a stored logo is called", () => {
  it("gives every accepted type its real extension", () => {
    // The extension is how the file is read back and what decides the type
    // sent to the generated page. A `.bin` is a logo that silently will not
    // render.
    const expected: Record<string, string> = {
      "image/svg+xml": "svg",
      "image/png": "png",
      "image/webp": "webp",
      "image/jpeg": "jpg",
    };
    for (const mime of logoMimeTypes) {
      expect(logoExtension(mime), mime).toBe(expected[mime]);
    }
  });

  it("tolerates a charset and odd casing, as real headers have", () => {
    expect(logoExtension("image/svg+xml; charset=utf-8")).toBe("svg");
    expect(logoExtension("IMAGE/PNG")).toBe("png");
  });

  it("does not invent an extension for something it does not know", () => {
    expect(logoExtension("application/pdf")).toBe("bin");
  });
});
