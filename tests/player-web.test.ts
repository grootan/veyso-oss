import { describe, expect, it } from "vitest";
import {
  NOT_AVAILABLE,
  NOT_LOADED,
  captionsOnStart,
  loadFailure,
  parseShare,
  parsePlayerPath,
  readGateToken,
  resumeAt,
  saveGateToken,
  shouldCountView,
  viewerId,
  wantsAutoplay,
} from "../apps/web/src/player/playerLogic.js";

const memory = () => {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
};
const broken = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("the player's address", () => {
  it("reads the link and the embed", () => {
    expect(parsePlayerPath("/v/k7Qm2xPa9c")).toEqual({ surface: "link", slug: "k7Qm2xPa9c" });
    expect(parsePlayerPath("/e/k7Qm2xPa9c/")).toEqual({ surface: "embed", slug: "k7Qm2xPa9c" });
    expect(parsePlayerPath("/x/k7Qm2xPa9c")).toBeNull();
    expect(parsePlayerPath("/v/../etc")).toBeNull();
  });
});

describe("what the player keeps in the browser", () => {
  it("keeps one viewer id", () => {
    const store = memory();
    const first = viewerId(store, () => "id-1");
    expect(viewerId(store, () => "id-2")).toBe(first);
  });
  it("still works when storage throws: a new id, and the gate asks again", () => {
    expect(viewerId(broken, () => "id-3")).toBe("id-3");
    expect(() => saveGateToken(broken, "k7Qm2xPa9c", "t")).not.toThrow();
    expect(readGateToken(broken, "k7Qm2xPa9c")).toBeNull();
    expect(viewerId(null, () => "id-4")).toBe("id-4");
  });
  it("remembers the gate per video", () => {
    const store = memory();
    saveGateToken(store, "k7Qm2xPa9c", "token-a");
    expect(readGateToken(store, "k7Qm2xPa9c")).toBe("token-a");
    expect(readGateToken(store, "Z7Qm2xPa9c")).toBeNull();
  });
});

describe("playback", () => {
  it("carries the moment over to a new language, capped at its length", () => {
    expect(resumeAt(42, 120)).toBe(42);
    expect(resumeAt(130, 120)).toBe(120);
    expect(resumeAt(42, Number.NaN)).toBe(42);
  });
  it("counts a view once, after three seconds", () => {
    expect(shouldCountView(2.9, false)).toBe(false);
    expect(shouldCountView(3, false)).toBe(true);
    expect(shouldCountView(30, true)).toBe(false);
  });
});

describe("autoplay", () => {
  it("only starts on ?autoplay=1", () => {
    expect(wantsAutoplay("?autoplay=1")).toBe(true);
    expect(wantsAutoplay("?lang=de&autoplay=1")).toBe(true);
    expect(wantsAutoplay("?autoplay=0")).toBe(false);
    expect(wantsAutoplay("")).toBe(false);
  });
});

describe("parseShare", () => {
  const english = { code: "en", nativeName: "English", direction: "ltr", video: "/assets/a.mp4", cues: [] };
  const good = {
    title: "Demo",
    poster: null,
    durationSeconds: 30,
    startIn: "viewer",
    subtitlesWhenMuted: true,
    emailGate: false,
    madeWith: true,
    languages: [
      english,
      { ...english, code: "de", nativeName: "Deutsch", cues: [{ id: "a", start: 0, end: 1, text: "Hi" }] },
    ],
  };

  it("takes a share the player can show", () => {
    expect(parseShare(good)).toEqual(good);
  });

  it("refuses a body that is not a share", () => {
    for (const bad of [null, "oops", 3, [], {}, { ...good, title: undefined }, { ...good, languages: undefined }]) {
      expect(parseShare(bad)).toBeNull();
    }
  });

  it("refuses wrong types", () => {
    expect(parseShare({ ...good, durationSeconds: "30" })).toBeNull();
    expect(parseShare({ ...good, emailGate: "no" })).toBeNull();
    expect(parseShare({ ...good, poster: 1 })).toBeNull();
    expect(parseShare({ ...good, languages: [{ ...english, direction: "up" }] })).toBeNull();
    expect(parseShare({ ...good, languages: [{ ...english, video: 7 }] })).toBeNull();
    expect(parseShare({ ...good, languages: [{ ...english, cues: "none" }] })).toBeNull();
  });

  it("refuses no languages, or an English with nothing to play and no gate", () => {
    expect(parseShare({ ...good, languages: [] })).toBeNull();
    expect(parseShare({ ...good, languages: [{ ...english, video: null }] })).toBeNull();
    expect(parseShare({ ...good, emailGate: true, languages: [{ ...english, video: null }] })).not.toBeNull();
  });
});

describe("loadFailure", () => {
  it("says not available only when the share route says so", () => {
    expect(loadFailure(404)).toBe(NOT_AVAILABLE);
    for (const status of [429, 500, 502, null]) expect(loadFailure(status)).toBe(NOT_LOADED);
  });
});

describe("captionsOnStart", () => {
  const base = { muted: true, subtitlesWhenMuted: true, hasCues: true, ccOn: false };
  it("turns captions on for a muted start when the owner asked and there are cues", () => {
    expect(captionsOnStart(base)).toBe(true);
  });
  it("leaves them off otherwise", () => {
    expect(captionsOnStart({ ...base, muted: false })).toBe(false);
    expect(captionsOnStart({ ...base, subtitlesWhenMuted: false })).toBe(false);
    expect(captionsOnStart({ ...base, hasCues: false })).toBe(false);
  });
  it("never turns off captions the viewer already turned on", () => {
    expect(captionsOnStart({ ...base, muted: false, ccOn: true })).toBe(true);
  });
});
