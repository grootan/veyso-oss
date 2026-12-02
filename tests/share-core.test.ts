import { describe, expect, it } from "vitest";
import {
  SLUG_LENGTH,
  isSlug,
  leadsCsv,
  newSlug,
  nextWatched,
  normaliseEmail,
  shareStats,
  startLanguage,
} from "@veyso/core";

describe("share slugs", () => {
  it("are ten letters and digits", () => {
    for (let i = 0; i < 50; i++) {
      const slug = newSlug();
      expect(slug).toHaveLength(SLUG_LENGTH);
      expect(slug).toMatch(/^[A-Za-z0-9]{10}$/);
      expect(isSlug(slug)).toBe(true);
    }
  });

  it("skips bytes that would bias the alphabet", () => {
    // 248 and above are rejected (62 * 4 = 248); 0 is "A", 61 is "9", 62 wraps to "A".
    const bytes = [255, 248, 0, 61, 62, 1, 2, 3, 4, 5, 6, 7];
    let at = 0;
    const random = (n: number) => Uint8Array.from({ length: n }, () => bytes[at++ % bytes.length]!);
    expect(newSlug(random)).toBe("A9ABCDEFGH");
  });

  it("refuses anything else as a slug", () => {
    for (const bad of ["", "short", "k7Qm2xPa9c1", "k7Qm2xPa9-", "../etc/pas"]) expect(isSlug(bad)).toBe(false);
  });
});

describe("emails", () => {
  it("trims and lower-cases a plausible address", () => {
    expect(normaliseEmail("  Priya@Acme.COM ")).toBe("priya@acme.com");
  });
  it("refuses what is not one", () => {
    for (const bad of [
      "",
      "priya",
      "priya@",
      "@acme.com",
      "priya@acme",
      "pri ya@acme.com",
      `${"a".repeat(250)}@a.co`,
    ]) {
      expect(normaliseEmail(bad)).toBeNull();
    }
  });
});

describe("the starting language", () => {
  const available = ["en", "de", "fr"];
  it("takes ?lang when the share has it", () => {
    expect(startLanguage({ asked: "fr", preferred: ["de-AT"], startIn: "viewer", available })).toBe("fr");
  });
  it("matches ?lang whatever its case", () => {
    expect(startLanguage({ asked: "DE", preferred: [], startIn: "source", available })).toBe("de");
  });
  it("ignores a ?lang the share does not have", () => {
    expect(startLanguage({ asked: "ja", preferred: ["de-AT"], startIn: "viewer", available })).toBe("de");
  });
  it("matches the viewer's languages by their primary subtag, in order", () => {
    expect(startLanguage({ asked: null, preferred: ["pt-BR", "FR-ca", "de"], startIn: "viewer", available })).toBe(
      "fr",
    );
  });
  it("falls back to the English", () => {
    expect(startLanguage({ asked: null, preferred: ["ja"], startIn: "viewer", available })).toBe("en");
  });
  it("starts in the English when the owner asked for that, unless ?lang says otherwise", () => {
    expect(startLanguage({ asked: null, preferred: ["de"], startIn: "source", available })).toBe("en");
    expect(startLanguage({ asked: "de", preferred: [], startIn: "source", available })).toBe("de");
  });
});

describe("progress", () => {
  it("only goes up, and never past the end", () => {
    expect(nextWatched(10, 20, 100)).toBe(20);
    expect(nextWatched(30, 20, 100)).toBe(30);
    expect(nextWatched(30, 500, 100)).toBe(100);
  });
  it("ignores what is not a number", () => {
    expect(nextWatched(10, Number.NaN, 100)).toBe(10);
    expect(nextWatched(10, -5, 100)).toBe(10);
    expect(nextWatched(10, Number.POSITIVE_INFINITY, 100)).toBe(10);
  });
});

describe("stats", () => {
  const view = (
    viewerId: string,
    watchedSeconds: number,
    more: Partial<Parameters<typeof shareStats>[0][number]> = {},
  ) => ({
    viewerId,
    surface: "link" as const,
    language: "en",
    watchedSeconds,
    durationSeconds: 100,
    ...more,
  });

  it("counts views, viewers, the average and the drop-off", () => {
    const stats = shareStats([
      view("a", 10),
      view("a", 60, { language: "de", surface: "embed" }),
      view("b", 98),
      view("c", 32, { language: "de" }),
    ]);
    expect(stats.views).toBe(4);
    expect(stats.uniqueViewers).toBe(3);
    expect(stats.averagePercent).toBe(50); // (10 + 60 + 98 + 32) / 4 = 50
    expect(stats.reached).toEqual({ 25: 3, 50: 2, 75: 1, 100: 1 });
    expect(stats.byLanguage).toEqual({ en: 2, de: 2 });
    expect(stats.bySurface).toEqual({ link: 3, embed: 1 });
  });

  it("is all zeros with no views, and survives a zero duration", () => {
    expect(shareStats([])).toEqual({
      views: 0,
      uniqueViewers: 0,
      averagePercent: 0,
      reached: { 25: 0, 50: 0, 75: 0, 100: 0 },
      byLanguage: {},
      bySurface: { link: 0, embed: 0 },
    });
    expect(shareStats([view("a", 5, { durationSeconds: 0 })]).averagePercent).toBe(0);
  });
});

describe("the emails CSV", () => {
  it("writes a header and one row per email, escaping formulas and quotes", () => {
    const csv = leadsCsv([
      {
        email: "=cmd@evil.com",
        firstSeenAt: new Date("2026-10-14T09:00:00Z"),
        lastSeenAt: new Date("2026-10-15T10:30:00Z"),
        views: 3,
        furthestPercent: 87,
        language: "de",
      },
      {
        email: 'a"b@acme.com',
        firstSeenAt: new Date("2026-10-14T09:00:00Z"),
        lastSeenAt: new Date("2026-10-14T09:00:00Z"),
        views: 1,
        furthestPercent: 100,
        language: "en",
      },
    ]);
    expect(csv).toBe(
      [
        "email,first_watched,last_watched,views,furthest_percent,language",
        "'=cmd@evil.com,2026-10-14T09:00:00.000Z,2026-10-15T10:30:00.000Z,3,87,de",
        '"a""b@acme.com",2026-10-14T09:00:00.000Z,2026-10-14T09:00:00.000Z,1,100,en',
        "",
      ].join("\r\n"),
    );
  });

  it("defuses a cell that starts with a tab or a carriage return", () => {
    const row = (email: string) =>
      leadsCsv([
        {
          email,
          firstSeenAt: new Date("2026-10-14T09:00:00Z"),
          lastSeenAt: new Date("2026-10-14T09:00:00Z"),
          views: 1,
          furthestPercent: 0,
          language: "en",
        },
      ]).split("\r\n")[1];
    expect(row("\t=1+1")).toBe("'\t=1+1,2026-10-14T09:00:00.000Z,2026-10-14T09:00:00.000Z,1,0,en");
    expect(row("\r=1+1")).toBe('"\'\r=1+1",2026-10-14T09:00:00.000Z,2026-10-14T09:00:00.000Z,1,0,en');
  });
});
