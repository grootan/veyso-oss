import { describe, expect, it } from "vitest";
import { downloadFilename } from "@veyso/core";
import { contentDisposition } from "@veyso/media";

/**
 * What an exported video is called, and how that name survives being put in a
 * header.
 *
 * Exports were named `render-<uuid>.mp4` — the storage key with an extension on
 * it, which is fine for a bucket and useless in a downloads folder holding six
 * of them. They take the project's name now, and a project name is typed by a
 * person, so most of what follows is about the characters people actually use.
 *
 * The header cases matter more than they look. This string ends up in a
 * `Content-Disposition`, and a quote or a newline in it does not produce an odd
 * filename — it ends the header early, which is response splitting.
 */
describe("naming an export after its project", () => {
  it("uses the project's own name, capitalisation and all", () => {
    // Not lower-cased. It is the title somebody typed, and a downloads folder
    // reads better with it than with everything flattened.
    expect(downloadFilename("Connect Discord to your workspace", "mp4")).toBe("Connect-Discord-to-your-workspace.mp4");
  });

  it("keeps the extension the render actually produced", () => {
    expect(downloadFilename("A demo", "webm")).toBe("A-demo.webm");
  });

  it("keeps accented letters as letters rather than dropping them", () => {
    // "Café" becoming "Caf" reads as a truncation bug in the export.
    expect(downloadFilename("Café workflow", "mp4")).toBe("Cafe-workflow.mp4");
  });

  it("collapses the punctuation people put in titles", () => {
    expect(downloadFilename("Invoices: end-to-end (v2)", "mp4")).toBe("Invoices-end-to-end-v2.mp4");
    expect(downloadFilename("  spaced   out  ", "mp4")).toBe("spaced-out.mp4");
  });

  it("never ends up as nothing", () => {
    // A name in a script this does not carry, or a name of only punctuation.
    expect(downloadFilename("日本語のデモ", "mp4")).toBe("veyso-video.mp4");
    expect(downloadFilename("///", "mp4")).toBe("veyso-video.mp4");
    expect(downloadFilename("", "mp4")).toBe("veyso-video.mp4");
  });

  it("stays short enough for a filesystem", () => {
    const name = downloadFilename("x".repeat(400), "mp4");
    // 255 bytes is where filesystems stop, and a browser may add " (1)".
    expect(name.length).toBeLessThanOrEqual(124);
    expect(name.endsWith(".mp4")).toBe(true);
  });

  it("never leaves a trailing hyphen where the cut landed", () => {
    expect(downloadFilename("A very long title that happens to be cut mid word", "mp4")).not.toContain("-.");
  });

  it("refuses a made-up extension", () => {
    // The extension comes from `renderJob.format`, but a column is not a
    // promise, and "mp4/../../etc" is not an extension.
    expect(downloadFilename("demo", "../../etc/passwd")).toBe("demo.etcpasswd");
    expect(downloadFilename("demo", "")).toBe("demo.mp4");
  });
});

describe("putting that name in a header", () => {
  it("quotes it for every browser and repeats it for the rest", () => {
    const header = contentDisposition("connect-discord.mp4");
    expect(header).toContain('attachment; filename="connect-discord.mp4"');
    expect(header).toContain("filename*=UTF-8''connect-discord.mp4");
  });

  it("cannot be broken out of with a quote", () => {
    // The attack: a project named `x".mp4` would otherwise close the quoted
    // value early and let whatever follows be read as header syntax.
    const header = contentDisposition('evil".mp4');
    expect(header.match(/"/g)).toHaveLength(2);
  });

  it("cannot be broken out of with a newline", () => {
    // And this one is response splitting rather than a filename problem.
    const header = contentDisposition("evil\r\nSet-Cookie: a=b.mp4");
    expect(header).not.toContain("\r");
    expect(header).not.toContain("\n");
  });

  it("carries a non-ASCII name in the form that can hold it", () => {
    const header = contentDisposition("café.mp4");
    // The quoted form is ASCII-only by spec, so the accent lives in the
    // percent-encoded one beside it.
    expect(header).toContain("filename*=UTF-8''caf%C3%A9.mp4");
  });
});
