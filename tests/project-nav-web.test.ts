import { describe, expect, it } from "vitest";
import { projectNavLinks, shareStatus } from "../apps/web/src/components/projectPages.js";

describe("the project nav", () => {
  it("edits a product video in the editor and a launch film in its studio; export and views are the same", () => {
    expect(projectNavLinks("p1", "demo").map((link) => link.href)).toEqual([
      "/projects/p1/editor",
      "/projects/p1/render",
      "/projects/p1/views",
    ]);
    expect(projectNavLinks("p1", "launch").map((link) => link.href)).toEqual([
      "/projects/p1",
      "/projects/p1/render",
      "/projects/p1/views",
    ]);
  });

  it("says Live or Draft, and nothing while it is not known", () => {
    expect(shareStatus(true)?.label).toBe("Live");
    expect(shareStatus(false)?.label).toBe("Draft");
    expect(shareStatus(null)).toBeNull();
  });
});
