import { describe, expect, it } from "vitest";
import { projectNameFromFile } from "./project-name.js";

/**
 * The name is read off the file rather than asked for.
 *
 * A recording arrives already called something — the tool that made it named
 * it — and typing that name a second time is a question with the answer
 * already in the room.
 */
describe("naming a project after its recording", () => {
  it("drops the extension", () => {
    expect(projectNameFromFile("Connecting-Discord.mov")).toBe("Connecting Discord");
  });

  it("keeps the dots inside a name, and only takes the last one", () => {
    // What a screen recorder actually produces.
    expect(projectNameFromFile("Screen Recording 2026-08-20 at 5.36.42 PM.mov")).toBe(
      "Screen Recording 2026 08 20 at 5.36.42 PM",
    );
  });

  it("reads separators as spaces without leaving runs of them", () => {
    expect(projectNameFromFile("my_demo__v2.mp4")).toBe("my demo v2");
    expect(projectNameFromFile("a - b.webm")).toBe("a b");
  });

  it("keeps a name that has no extension at all", () => {
    expect(projectNameFromFile("demo")).toBe("demo");
  });

  it("falls back rather than naming a project nothing", () => {
    expect(projectNameFromFile(".mov")).toBe("Untitled recording");
    expect(projectNameFromFile("   ")).toBe("Untitled recording");
    expect(projectNameFromFile("___.mp4")).toBe("Untitled recording");
    expect(projectNameFromFile("")).toBe("Untitled recording");
  });

  it("does not hand back a name longer than the field allows", () => {
    expect(projectNameFromFile(`${"x".repeat(400)}.mp4`).length).toBeLessThanOrEqual(120);
  });
});
