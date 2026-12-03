import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every route that names a project must go through `requireProject`.
 *
 * Whether a project exists is answered in one place — `requireProject` — and
 * the reason that works is that every project route goes through it. There are
 * thirty-odd of them, and "remember to call it" fails silently, once, in
 * whichever route somebody adds next.
 *
 * So this reads the source. It is a blunt instrument and deliberately so: a
 * route that mentions `:id` and never mentions `requireProject` is either a
 * leak or a considered exception, and a considered exception should have to say
 * so out loud by being added to the list below.
 *
 * When this fails, the fix is almost always one line —
 * `await requireProject(id);` — and not an entry in ALLOWED.
 */
const SOURCE = join(import.meta.dirname ?? __dirname, "../apps/api/src/routes/projects.ts");
/** Other route files that name a project by `:id`, held to the same rule. */
const OTHER_SOURCES = [
  join(import.meta.dirname ?? __dirname, "../apps/api/src/routes/launch-versions.ts"),
  join(import.meta.dirname ?? __dirname, "../apps/api/src/routes/languages.ts"),
];

/**
 * Routes that legitimately need no ownership check, each with what stands in
 * for it (asserted below). Keep it short.
 *
 * - The signed languages zip: a browser navigates to it and cannot send a
 *   token, so a link issued by `download-link` (which does call
 *   `requireProject`) carries a signature over the project, the version and an
 *   expiry instead.
 */
const ALLOWED = new Set<string>(["GET /api/projects/:id/languages/signed.zip"]);

/**
 * One route's source, from its declaration to the next one.
 *
 * Sliced at the next route rather than at a character count. A fixed window
 * measures the comments as well as the code, so adding an explanation to a
 * route could fail a test about what that route *does* — which happened, and
 * sends somebody looking for a security regression that is not there.
 */
function routeBlock(text: string, declaration: string): string {
  const start = text.indexOf(declaration);
  expect(start).toBeGreaterThan(0);
  const next = text.slice(start + declaration.length).search(/\n {2}app\.(get|post|put|patch|delete)/);
  return next === -1 ? text.slice(start) : text.slice(start, start + declaration.length + next);
}

function projectRoutes(source = SOURCE): { name: string; body: string }[] {
  const text = readFileSync(source, "utf8");
  const blocks = text.split(/\n {2}app\.(?=get|post|put|patch|delete)/);
  const routes: { name: string; body: string }[] = [];
  for (const block of blocks) {
    const match = /^(get|post|put|patch|delete)\(\s*"([^"]+)"/.exec(block);
    if (!match) continue;
    const [, verb, path] = match;
    if (!path.includes("/:id")) continue;
    routes.push({ name: `${verb.toUpperCase()} ${path}`, body: block });
  }
  return routes;
}

describe("project routes check the project exists", () => {
  const routes = projectRoutes();

  it("finds the routes at all, so a rename cannot make this vacuous", () => {
    // If the parser stops matching, every assertion below passes trivially.
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.map((r) => r.name)).toContain("GET /api/projects/:id");
  });

  for (const route of projectRoutes()) {
    it(`${route.name} calls requireProject`, () => {
      if (ALLOWED.has(route.name)) return;
      expect(route.body).toContain("requireProject");
    });
  }

  for (const source of OTHER_SOURCES) {
    const routes = projectRoutes(source);
    it(`finds the routes in ${source.split("/").pop()}`, () => {
      expect(routes.length).toBeGreaterThan(0);
    });
    for (const route of routes) {
      it(`${route.name} calls requireProject`, () => {
        if (ALLOWED.has(route.name)) return;
        expect(route.body).toContain("requireProject");
      });
    }
  }

  it("lets the signed zip through only on a verified signature", () => {
    const languages = readFileSync(OTHER_SOURCES[1], "utf8");
    const signed = routeBlock(languages, 'app.get("/api/projects/:id/languages/signed.zip"');
    expect(signed).toContain("verifyZipLink(");
    const issuer = routeBlock(languages, 'app.get("/api/projects/:id/languages/download-link"');
    expect(issuer).toContain("requireProject");
  });

  it("answers for a project by its id alone, with no account in sight", () => {
    const text = readFileSync(SOURCE, "utf8");
    expect(text).toContain("export async function requireProject(id: string): Promise<Project>");
    for (const gone of ["accountOf", "teamScope", "sameTeam", "request.account"]) {
      expect(text, gone).not.toContain(gone);
    }
  });

  it("creates and lists projects without an owner", () => {
    const text = readFileSync(SOURCE, "utf8");
    expect(routeBlock(text, 'app.post("/api/projects"')).not.toMatch(/userId|orgId/);
    expect(routeBlock(text, 'app.get("/api/projects"')).not.toMatch(/userId|orgId/);
  });
});
