import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("starting a new project", () => {
  const routes = read("apps/web/src/main.tsx");
  const chooser = read("apps/web/src/routes/NewProjectChooser.tsx");

  it("asks which kind of video first", () => {
    expect(routes).toMatch(/path: "\/projects\/new", element: <NewProjectChooser \/>/);
  });

  it("sends each kind to a page that exists", () => {
    for (const to of chooser.matchAll(/to: "([^"]+)"/g)) {
      expect(routes).toContain(`path: "${to[1]}"`);
    }
    expect([...chooser.matchAll(/to: "([^"]+)"/g)].map((match) => match[1])).toEqual([
      "/projects/new/demo",
      "/projects/new/launch",
    ]);
  });

  it("keeps the launch video off the recording page", () => {
    expect(read("apps/web/src/routes/NewProject.tsx")).not.toContain("/projects/new/launch");
  });
});
